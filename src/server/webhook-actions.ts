"use server";

/*
 * 7.9 AU-9 Settings ▸ Connectors ▸ Webhooks: owners and admins only. The person saving must have full access to every table
 * named, and the endpoint then runs as them. A secret and an incoming address are shown once, in the answer that made them.
 */
import { translator } from "@/i18n/translator";
import { randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { resolveAppOrigin } from "@/lib/app-url";
import { NOT_WRITABLE, WEBHOOK_EVENTS } from "@/lib/automations/connector-fields";
import { isOwnIncoming } from "@/lib/automations/links";
import { checkPublicUrl } from "@/lib/net/public-host";
import { canManageOrg } from "@/lib/org";
import { writeAudit } from "./audit-write";
import { hashWebhookToken } from "./connectors/webhooks-in";
import { creatorCanOpenAll, enqueueTest } from "./connectors/webhooks-out";
import { db, schema } from "./db";
import type { Tx } from "./automations/rows";
import { AppError, requirePage } from "./pages";
import { seal } from "./secret-box";
import { getCurrentUser, type CurrentUser } from "./session";

const say = translator(undefined, "connectors");

const { webhookEndpoints: E, webhookDeliveries: D, connectorEvents: ev, databaseProps, pages } = schema;

/** Endpoints an organisation may have, both directions together. */
const LIMIT = 20;
const name = z.string().trim().min(1).max(120);
const outgoing = z.strictObject({ name, url: z.string().trim().min(1).max(2000), tableIds: z.array(z.uuid()).min(1).max(50), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length) });
const incoming = z.strictObject({
  name,
  tableId: z.uuid(),
  /** The column that says which row a call is about; none: every call adds a row. */
  keyPropId: z.uuid().nullable().default(null),
  /** Key in the sender's JSON to a column id or "title". */
  fieldMap: z.record(z.string().min(1).max(100), z.union([z.uuid(), z.literal("title")])),
});

async function requireWebhookAdmin(): Promise<CurrentUser> {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", say("error.adminsOnly"));
  return me;
}
const parse = <T extends z.ZodType>(s: T, v: unknown): z.output<T> => {
  const r = s.safeParse(v);
  if (!r.success) throw new AppError("VALIDATION", say("error.invalid"));
  return r.data;
};
async function requireEndpoint(me: CurrentUser, id: unknown, direction?: "in" | "out") {
  const parsed = z.uuid().safeParse(id);
  const [row] = parsed.success ? await db.select().from(E).where(and(eq(E.id, parsed.data), eq(E.workspaceId, me.workspaceId))) : [];
  if (!row || (direction && row.direction !== direction)) throw new AppError("NOT_FOUND", say("error.notFound"));
  return row;
}
/** Live tables of this organisation the person has full access to; anything else reads as not found. */
async function requireTables(me: CurrentUser, ids: string[]) {
  for (const id of ids) {
    const page = await requirePage(me, id, "full").catch(() => null);
    if (!page) throw new AppError("NOT_FOUND", say("error.noTable"));
    const [t] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, id), eq(pages.workspaceId, me.workspaceId), eq(pages.kind, "database")));
    if (!t) throw new AppError("NOT_FOUND", say("error.noTable"));
  }
}
function checkUrl(url: string) {
  const c = checkPublicUrl(url);
  if (!c.ok) throw new AppError("VALIDATION", say("error.badUrl"));
  // Sending to our own incoming address would have the app feed itself.
  if (isOwnIncoming(url)) throw new AppError("VALIDATION", say("error.ownUrl"));
}
async function checkMapping(tableId: string, keyPropId: string | null, fieldMap: Record<string, string>) {
  const targets = Object.values(fieldMap);
  if (!targets.length || targets.length > 100) throw new AppError("VALIDATION", say("error.noFields"));
  if (new Set(targets).size !== targets.length) throw new AppError("VALIDATION", say("error.fieldTwice"));
  const props = await db.select({ id: databaseProps.id, type: databaseProps.type }).from(databaseProps).where(eq(databaseProps.databasePageId, tableId));
  const writable = new Set(props.filter((p) => !NOT_WRITABLE.includes(p.type)).map((p) => p.id));
  if (targets.some((t) => t !== "title" && !writable.has(t))) throw new AppError("VALIDATION", say("error.badField"));
  if (keyPropId && !targets.includes(keyPropId)) throw new AppError("VALIDATION", say("error.keyNotMapped"));
}

const audit = (tx: Tx, me: CurrentUser, action: string, e: { id: string; name: string; direction: string }) =>
  writeAudit(tx, { workspaceId: me.workspaceId, actorId: me.id, actorLabel: me.name, action, targetType: "webhook", targetId: e.id, targetLabel: e.name, detail: { direction: e.direction } });

const newSecret = () => `whsec_${randomBytes(32).toString("base64url")}`;
const newToken = () => randomBytes(32).toString("base64url");
/** The address a sender calls. APP_URL, never the request's Host header. */
function addressOf(token: string) {
  const origin = resolveAppOrigin("localhost:3100"); // the host only matters when APP_URL is unset (development)
  return `${origin ?? ""}/api/connectors/webhook/${token}`;
}

/** Inserts within the organisation's limit (one at a time per organisation, so two at once can't pass it). */
async function add(me: CurrentUser, values: Omit<typeof E.$inferInsert, "workspaceId" | "createdBy">) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`webhooks:${me.workspaceId}`}))`);
    const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(E).where(eq(E.workspaceId, me.workspaceId))) as [{ n: number }];
    if (n >= LIMIT) throw new AppError("VALIDATION", say("error.tooManyEndpoints", { max: LIMIT }));
    const [row] = await tx.insert(E).values({ ...values, workspaceId: me.workspaceId, createdBy: me.id }).returning();
    await audit(tx, me, "webhook.created", row!);
    return row!;
  });
}

export async function createOutgoingWebhook(input: z.input<typeof outgoing>): Promise<{ id: string; secret: string }> {
  const me = await requireWebhookAdmin();
  const v = parse(outgoing, input);
  checkUrl(v.url);
  await requireTables(me, v.tableIds);
  const secret = newSecret();
  const row = await add(me, { direction: "out", name: v.name, url: v.url, tableIds: [...new Set(v.tableIds)], events: [...new Set(v.events)], sealedSecret: seal(secret) });
  return { id: row.id, secret };
}

export async function createIncomingWebhook(input: z.input<typeof incoming>): Promise<{ id: string; url: string; secret: string }> {
  const me = await requireWebhookAdmin();
  const v = parse(incoming, input);
  await requireTables(me, [v.tableId]);
  await checkMapping(v.tableId, v.keyPropId, v.fieldMap);
  const secret = newSecret();
  const token = newToken();
  const row = await add(me, { direction: "in", name: v.name, targetTableId: v.tableId, keyPropId: v.keyPropId, fieldMap: v.fieldMap, tokenHash: hashWebhookToken(token), sealedSecret: seal(secret) });
  return { id: row.id, url: addressOf(token), secret };
}

/** Saving makes the person saving the one it runs as, so they need full access to every table it names. */
async function save(me: CurrentUser, endpoint: typeof E.$inferSelect, set: Partial<typeof E.$inferInsert>, action = "webhook.updated") {
  await db.transaction(async (tx) => {
    await tx.update(E).set({ ...set, createdBy: me.id, updatedAt: new Date() }).where(eq(E.id, endpoint.id));
    await audit(tx, me, action, { ...endpoint, name: set.name ?? endpoint.name });
  });
}

export async function updateOutgoingWebhook(id: string, input: z.input<typeof outgoing>): Promise<void> {
  const me = await requireWebhookAdmin();
  const e = await requireEndpoint(me, id, "out");
  const v = parse(outgoing, input);
  checkUrl(v.url);
  await requireTables(me, v.tableIds);
  await save(me, e, { name: v.name, url: v.url, tableIds: [...new Set(v.tableIds)], events: [...new Set(v.events)], lastError: null });
}

export async function updateIncomingWebhook(id: string, input: z.input<typeof incoming>): Promise<void> {
  const me = await requireWebhookAdmin();
  const e = await requireEndpoint(me, id, "in");
  const v = parse(incoming, input);
  await requireTables(me, [v.tableId]);
  await checkMapping(v.tableId, v.keyPropId, v.fieldMap);
  await save(me, e, { name: v.name, targetTableId: v.tableId, keyPropId: v.keyPropId, fieldMap: v.fieldMap, lastError: null });
}

export async function setWebhookPaused(id: string, paused: boolean): Promise<void> {
  const me = await requireWebhookAdmin();
  const e = await requireEndpoint(me, id);
  const tables = e.direction === "in" ? (e.targetTableId ? [e.targetTableId] : []) : e.tableIds;
  if (paused === true) {
    await db.transaction(async (tx) => {
      await tx.update(E).set({ status: "paused", updatedAt: new Date() }).where(eq(E.id, e.id));
      await audit(tx, me, "webhook.paused", e);
    });
    return;
  }
  await requireTables(me, tables);
  await save(me, e, { status: "active", failingSince: null, lastError: null }, "webhook.resumed");
  // What is still waiting goes now; anything older than a day was dropped while it was paused.
  await db.update(D).set({ nextAt: new Date() }).where(and(eq(D.endpointId, e.id), eq(D.status, "queued")));
}

export async function rotateWebhookSecret(id: string): Promise<{ secret: string; url?: string }> {
  const me = await requireWebhookAdmin();
  const e = await requireEndpoint(me, id);
  await requireTables(me, e.direction === "in" ? (e.targetTableId ? [e.targetTableId] : []) : e.tableIds);
  const secret = newSecret();
  const token = e.direction === "in" ? newToken() : null;
  await save(me, e, { sealedSecret: seal(secret), ...(token ? { tokenHash: hashWebhookToken(token) } : {}) }, "webhook.secret_rotated");
  return { secret, ...(token ? { url: addressOf(token) } : {}) };
}

export async function deleteWebhook(id: string): Promise<void> {
  const me = await requireWebhookAdmin();
  const e = await requireEndpoint(me, id);
  await db.transaction(async (tx) => {
    await tx.delete(E).where(eq(E.id, e.id));
    await audit(tx, me, "webhook.deleted", e);
  });
}

export async function sendTestWebhook(id: string): Promise<void> {
  const me = await requireWebhookAdmin();
  const e = await requireEndpoint(me, id, "out");
  if (e.status !== "active") throw new AppError("VALIDATION", say("error.resumeFirst"));
  if (!(await creatorCanOpenAll(e))) throw new AppError("VALIDATION", say("error.creatorNoAccess"));
  await enqueueTest(e);
}

/** The organisation's endpoints. Never the secret, the token or its hash. */
export async function listWebhooks() {
  const me = await requireWebhookAdmin();
  return db
    .select({
      id: E.id, direction: E.direction, name: E.name, status: E.status, url: E.url, tableIds: E.tableIds, events: E.events,
      targetTableId: E.targetTableId, keyPropId: E.keyPropId, fieldMap: E.fieldMap, lastOkAt: E.lastOkAt, lastError: E.lastError, failingSince: E.failingSince, createdAt: E.createdAt,
    })
    .from(E)
    .where(eq(E.workspaceId, me.workspaceId))
    .orderBy(desc(E.createdAt));
}

/** The last 50 deliveries of an outgoing endpoint, without what was sent. */
export async function webhookDeliveries(id: string) {
  const me = await requireWebhookAdmin();
  const e = await requireEndpoint(me, id, "out");
  return db
    .select({ id: D.id, event: D.event, status: D.status, attempts: D.attempts, responseStatus: D.responseStatus, error: D.error, nextAt: D.nextAt, createdAt: D.createdAt, finishedAt: D.finishedAt })
    .from(D)
    .where(eq(D.endpointId, e.id))
    .orderBy(desc(D.createdAt))
    .limit(50);
}

/** An endpoint's last 50 calls. */
export async function webhookLog(id: string) {
  const me = await requireWebhookAdmin();
  const e = await requireEndpoint(me, id);
  return db
    .select({ id: ev.id, at: ev.at, direction: ev.direction, status: ev.status, summary: ev.summary })
    .from(ev)
    .where(eq(ev.endpointId, e.id))
    .orderBy(desc(ev.at))
    .limit(50);
}
