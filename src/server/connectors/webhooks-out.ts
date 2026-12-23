/*
 * 7.9 AU-9 outgoing webhooks (docs/spec/7.9-build-plan.md sections 4, 5 and 7). Loaded by the collab process: no "server-only"
 * import. A delivery row is queued per endpoint and event, then sent signed by deliveriesTick. The claim (attempts, lease) is
 * saved before the send: after a crash the same call is sent again with the same Polarein-Event-Id. Access and hidden fields
 * are read again at the moment of sending. Nothing of a payload or an answer is logged.
 */
import { translator } from "../../i18n/translator";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { accessNow } from "../access-sql";
import type { RowEvent } from "../automations/events";
import type { Tx } from "../automations/rows";
import { db, schema } from "../db";
import { withWorkspace } from "../db/tenant";
import { hiddenForAudience } from "../hidden-props";
import { pinnedRequest, type PinnedDeps } from "../net/pinned-request";
import { hit } from "../rate-count";
import { open } from "../secret-box";
import { EVENT_ID_HEADER, SIGNATURE_HEADER, signWebhook } from "../../lib/automations/signature";
import { cut, logEvent, tellAdmins } from "./connections";

const say = translator(undefined, "connectors");

const { webhookEndpoints: E, webhookDeliveries: D, connectorEvents, databaseProps, pages } = schema;

/** The wait before retry 1, 2, …: after the last one, the delivery has had its 24 hours. */
export const RETRY_MS = [1, 5, 30, 120, 360, 900].map((m) => m * 60_000);
const PER_MINUTE = 50;
const TIMEOUT_MS = 10_000;
const LEASE_MS = 2 * 60_000;
const PAUSED_KEEP_MS = 24 * 3600_000;
const MAX_BODY = 256 * 1024;
/** Endpoints sending at once: in all, and for one organisation. */
const LANES = 20;
const LANES_PER_ORG = 5;
const PER_LANE = 5;
/** The tick returns after this even if a slow address is still being waited for; its lane finishes on its own. */
const TICK_WAIT_MS = 4000;

type Endpoint = typeof E.$inferSelect;
type Delivery = typeof D.$inferSelect;
type Field = { id: string; name: string; type: string; value: unknown };
export type WebhookPayload = {
  id: string;
  event: string;
  at: string;
  table?: { id: string; name: string };
  row?: { id: string; title: string; fields?: Field[] };
  changed?: string[];
  commentId?: string;
  source?: { kind: string; label: string };
  restored?: true;
  /** The values were too large to send. */
  truncated?: true;
};

/** A uuid that is the same for every retry of one event. */
function stableId(...parts: string[]): string {
  const h = createHash("sha256").update(parts.join("\n")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * The person the endpoint runs as, now: can they open the row (or, once it is purged, its table)? `gone`: the row has left the
 * table (row.deleted), maybe to a place of its own: the table decides then, unless the row itself is now restricted.
 */
async function creatorCanOpen(createdBy: string | null, rowId: string, tableId: string, gone = false): Promise<boolean> {
  if (!createdBy) return false;
  const q = db.$client as unknown as Parameters<typeof accessNow>[0];
  if (gone) {
    const [row] = await db.select({ parentId: pages.parentId, restricted: pages.accessRestricted }).from(pages).where(eq(pages.id, rowId));
    if (row && row.parentId !== tableId) return !row.restricted && opens(createdBy, tableId);
  }
  let a = await accessNow(q, createdBy, rowId);
  if (a.personOk && !a.pageKnown) a = await accessNow(q, createdBy, tableId);
  return a.personOk && a.level !== null;
}

async function opens(userId: string, pageId: string): Promise<boolean> {
  const a = await accessNow(db.$client as unknown as Parameters<typeof accessNow>[0], userId, pageId);
  return a.personOk && a.level !== null;
}

/** Nothing this endpoint covers will ever be sent: its person has left, or can open none of its tables. */
async function runsNoMore(endpoint: Endpoint): Promise<boolean> {
  if (!endpoint.createdBy) return true;
  for (const tableId of endpoint.tableIds) if (await opens(endpoint.createdBy, tableId)) return false;
  return true;
}

/** Whether the endpoint may be tested: the same check as for a real event, on every table it names. */
export async function creatorCanOpenAll(endpoint: { createdBy: string | null; tableIds: string[] }): Promise<boolean> {
  if (!endpoint.createdBy) return false;
  for (const tableId of endpoint.tableIds) if (!(await opens(endpoint.createdBy, tableId))) return false;
  return true;
}

/** Refused for access: flagged, and paused with the admins told when nothing at all could be sent any more. */
async function noAccess(endpoint: Endpoint) {
  const sentence = say("error.creatorNoAccess");
  if (!(await runsNoMore(endpoint))) return void (await flag(endpoint.id, sentence));
  await db.transaction(async (tx) => {
    const paused = await tx.update(E).set({ status: "paused", lastError: cut(sentence), updatedAt: new Date() }).where(and(eq(E.id, endpoint.id), eq(E.status, "active"))).returning({ id: E.id });
    if (!paused.length) return;
    await logEvent({ endpointId: endpoint.id, direction: "out", status: "refused", summary: sentence }, tx);
    await tellAdmins(tx, endpoint.workspaceId, `webhook-paused:${endpoint.id}:${randomUUID()}`, pausedNotice(endpoint, say("notice.pausedNoAccess")));
  });
}

const flag = (endpointId: string, sentence: string) => db.update(E).set({ lastError: cut(sentence), updatedAt: new Date() }).where(eq(E.id, endpointId));

/** One delivery row per active outgoing endpoint that covers this table and event. Run again for the same event, it adds nothing. */
export async function enqueueWebhooks(e: RowEvent): Promise<void> {
  const endpoints = await db
    .select()
    .from(E)
    .where(and(eq(E.workspaceId, e.workspaceId), eq(E.direction, "out"), eq(E.status, "active"), sql`${e.tableId}::uuid = any(${E.tableIds})`, sql`${e.kind}::text = any(${E.events})`));
  if (!endpoints.length) return;
  const [table] = await db.select({ name: pages.title }).from(pages).where(and(eq(pages.id, e.tableId), eq(pages.workspaceId, e.workspaceId)));
  if (!table) return;
  const hidden = await hiddenForAudience("member", e.workspaceId, e.tableId);
  const props = await db.select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type }).from(databaseProps).where(eq(databaseProps.databasePageId, e.tableId)).orderBy(databaseProps.position);
  const snap = e.after ?? e.before;
  let title = snap?.title;
  if (title === undefined) title = (await db.select({ title: pages.title }).from(pages).where(and(eq(pages.id, e.rowId), eq(pages.workspaceId, e.workspaceId))))[0]?.title ?? "";
  const fields = snap
    ? props.filter((p) => !hidden.has(p.id)).flatMap((p) => {
        const value = snap.props[p.id] ?? snap.computed[p.id];
        return value === undefined ? [] : [{ id: p.id, name: p.name, type: p.type, value }];
      })
    : undefined;
  const shown = new Set(props.filter((p) => !hidden.has(p.id)).map((p) => p.id));

  for (const endpoint of endpoints) {
    if (!(await creatorCanOpen(endpoint.createdBy, e.rowId, e.tableId, e.kind === "row.deleted"))) {
      await noAccess(endpoint);
      continue;
    }
    const eventId = stableId(e.id, e.rowId, e.kind, e.commentId ?? "");
    const payload: WebhookPayload = {
      id: eventId, event: e.kind, at: new Date(e.at).toISOString(), table: { id: e.tableId, name: table.name },
      row: { id: e.rowId, title, ...(fields ? { fields } : {}) },
      ...(e.kind === "row.updated" ? { changed: e.changed.filter((k) => k === "title" || shown.has(k)) } : {}),
      ...(e.commentId ? { commentId: e.commentId } : {}),
      ...(e.source ? { source: { kind: e.source.kind, label: e.source.label } } : {}),
      ...(e.restored ? { restored: true as const } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_BODY) {
      delete payload.row!.fields;
      payload.truncated = true;
    }
    await db
      .insert(D)
      .values({ workspaceId: e.workspaceId, endpointId: endpoint.id, eventId, event: e.kind, rowId: e.rowId, payload, nextAt: new Date() })
      .onConflictDoNothing();
  }
}

/** The "Send test" button: a delivery with no row, sent like any other. */
export async function enqueueTest(endpoint: { id: string; workspaceId: string }): Promise<void> {
  const eventId = randomUUID();
  const payload: WebhookPayload = { id: eventId, event: "test", at: new Date().toISOString() };
  await db.insert(D).values({ workspaceId: endpoint.workspaceId, endpointId: endpoint.id, eventId, event: "test", payload, nextAt: new Date() });
}

/* ------------------------------------------------------------------- sending */

const busy = new Map<string, string>(); // endpoint id -> workspace id, being sent to by this process
/** endpoint id -> when it last had a turn (a counter): the longest without one goes first, so a backlog can't hold the lanes. */
const lastTurn = new Map<string, number>();
let turns = 0;
let purgedAt = 0;

/** Old deliveries (30 days) and log lines (90 days), and what waited too long on a paused endpoint. */
async function purge(now: Date) {
  const dropped = await db
    .update(D)
    .set({ status: "failed", error: say("error.droppedPaused"), finishedAt: now, nextAt: null })
    .where(and(eq(D.status, "queued"), lt(D.createdAt, new Date(now.getTime() - PAUSED_KEEP_MS)), inArray(D.endpointId, db.select({ id: E.id }).from(E).where(eq(E.status, "paused")))))
    .returning({ id: D.id });
  if (dropped.length) console.warn(`[webhooks] dropped ${dropped.length} deliveries of paused endpoints`);
  if (now.getTime() - purgedAt < 3600_000) return;
  purgedAt = now.getTime();
  await db.delete(D).where(and(isNotNull(D.finishedAt), lt(D.finishedAt, new Date(now.getTime() - 30 * 86_400_000))));
  await db.delete(connectorEvents).where(lt(connectorEvents.at, new Date(now.getTime() - 90 * 86_400_000)));
}

const pausedNotice = (endpoint: Endpoint, message = say("notice.pausedMessage")) => ({ subject: say("notice.pausedSubject", { name: endpoint.name }), message, label: say("notice.label") });

/** Takes the endpoint's oldest due delivery: the attempt is counted and leased before anything is sent. */
async function claim(endpointId: string, now: Date): Promise<Delivery | null> {
  return db.transaction(async (tx) => {
    const [d] = await tx
      .select()
      .from(D)
      .where(and(eq(D.endpointId, endpointId), eq(D.status, "queued"), sql`(${D.nextAt} is null or ${D.nextAt} <= ${now.toISOString()}::timestamptz)`))
      .orderBy(D.createdAt, D.id)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!d) return null;
    const [claimed] = await tx.update(D).set({ attempts: d.attempts + 1, nextAt: new Date(now.getTime() + LEASE_MS) }).where(eq(D.id, d.id)).returning();
    return claimed!;
  });
}

const finish = (id: string, set: Partial<typeof D.$inferInsert>) => db.update(D).set(set).where(and(eq(D.id, id), eq(D.status, "queued")));

/** The payload as it may be sent now, or why it may not go. */
async function stillAllowed(endpoint: Endpoint, d: Delivery): Promise<WebhookPayload | string> {
  const payload = d.payload as unknown as WebhookPayload;
  if (!payload.table || !d.rowId) return payload; // a test
  if (!endpoint.tableIds.includes(payload.table.id)) return say("error.tableRemoved");
  if (!(await creatorCanOpen(endpoint.createdBy, d.rowId, payload.table.id, d.event === "row.deleted"))) return say("error.creatorNoAccess");
  const hidden = await hiddenForAudience("member", endpoint.workspaceId, payload.table.id);
  if (!hidden.size || !payload.row?.fields) return payload;
  return { ...payload, row: { ...payload.row, fields: payload.row.fields.filter((f) => !hidden.has(f.id)) }, ...(payload.changed ? { changed: payload.changed.filter((k) => !hidden.has(k)) } : {}) };
}

/** The delivery has had its last try: it fails, and the endpoint pauses if nothing at all has got through since it was made. */
async function giveUp(endpoint: Endpoint, d: Delivery, now: Date, status: number | null, problem: string) {
  await db.transaction(async (tx) => {
    await logEvent({ endpointId: endpoint.id, direction: "out", status: "failed", summary: say("log.notSent", { event: d.event, problem }) }, tx);
    await tx.update(D).set({ status: "failed", responseStatus: status, error: problem, finishedAt: now, nextAt: null }).where(eq(D.id, d.id));
    const paused = await tx
      .update(E)
      .set({ status: "paused", lastError: problem, updatedAt: now })
      .where(and(eq(E.id, endpoint.id), eq(E.status, "active"), sql`(${E.lastOkAt} is null or ${E.lastOkAt} < ${d.createdAt.toISOString()}::timestamptz)`))
      .returning({ id: E.id });
    if (paused.length) await tellAdmins(tx, endpoint.workspaceId, `webhook-paused:${endpoint.id}:${d.id}`, pausedNotice(endpoint));
    else await tx.update(E).set({ lastError: problem }).where(eq(E.id, endpoint.id));
  });
}

/** One attempt: send, then record. */
async function send(endpoint: Endpoint, d: Delivery, now: Date, deps?: PinnedDeps) {
  if (d.attempts > RETRY_MS.length + 1) return giveUp(endpoint, d, now, d.responseStatus, say("error.gaveUp"));
  const allowed = await stillAllowed(endpoint, d);
  if (typeof allowed === "string") {
    await finish(d.id, { status: "failed", error: allowed, finishedAt: now, nextAt: null });
    if (allowed === say("error.creatorNoAccess")) await noAccess(endpoint);
    else await flag(endpoint.id, allowed);
    await logEvent({ endpointId: endpoint.id, direction: "out", status: "refused", summary: allowed });
    return;
  }
  let status: number | null = null;
  let problem: string | null = null;
  try {
    const body = JSON.stringify(allowed);
    const res = await pinnedRequest(
      endpoint.url!,
      {
        method: "POST",
        headers: {
          "content-type": "application/json", "user-agent": "Polarein-Webhooks", "content-length": String(Buffer.byteLength(body)),
          [SIGNATURE_HEADER]: signWebhook(open(endpoint.sealedSecret!), body), [EVENT_ID_HEADER]: d.eventId,
        },
        body,
        timeoutMs: TIMEOUT_MS,
        maxBytes: 64 * 1024,
        truncate: true, // the status decides: what the receiver writes back is not used
      },
      deps,
    );
    status = res.status;
    if (res.status < 200 || res.status >= 300) problem = say("error.answered", { status: res.status });
  } catch (e) {
    const code = (e as { code?: string }).code;
    problem = say(code === "TIMEOUT" ? "error.timeout" : code === "BLOCKED" ? "error.blocked" : code === "REDIRECT" ? "error.redirect" : "error.unreachable");
  }

  if (!problem) {
    await db.transaction(async (tx) => {
      await tx.update(D).set({ status: "ok", responseStatus: status, error: null, finishedAt: now, nextAt: null }).where(eq(D.id, d.id));
      // A test shows the address answers; it says nothing about the events that were not sent.
      await tx.update(E).set({ lastOkAt: now, failingSince: null, ...(d.event === "test" ? {} : { lastError: null }) }).where(eq(E.id, endpoint.id));
      await logEvent({ endpointId: endpoint.id, direction: "out", status: "ok", summary: say("log.sent", { event: d.event }) }, tx);
    });
    return;
  }
  const retry = RETRY_MS[d.attempts - 1];
  if (retry === undefined) return giveUp(endpoint, d, now, status, problem);
  await db.transaction(async (tx) => {
    await logEvent({ endpointId: endpoint.id, direction: "out", status: "failed", summary: say("log.notSent", { event: d.event, problem }) }, tx);
    await tx.update(D).set({ responseStatus: status, error: problem, nextAt: new Date(now.getTime() + retry) }).where(and(eq(D.id, d.id), eq(D.status, "queued")));
    await tx.update(E).set({ failingSince: sql`coalesce(${E.failingSince}, ${now.toISOString()}::timestamptz)`, lastError: problem }).where(eq(E.id, endpoint.id));
  });
}

/** One endpoint's turn: a few deliveries, one after another. */
async function lane(endpointId: string, workspaceId: string, now: Date, deps?: PinnedDeps) {
  const started = Date.now();
  await withWorkspace(workspaceId, async () => {
    for (let i = 0; i < PER_LANE && Date.now() - started < TIMEOUT_MS; i++) {
      // Read each time: it may have been paused, edited or deleted since the last send.
      const [endpoint] = await db.select().from(E).where(and(eq(E.id, endpointId), eq(E.status, "active"), eq(E.direction, "out")));
      if (!endpoint?.url || !endpoint.sealedSecret) return;
      const d = await claim(endpointId, now);
      if (!d) return;
      const minute = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
      if ((await hit(`webhook-out:${endpointId}`, minute)) > PER_MINUTE) {
        await finish(d.id, { attempts: d.attempts - 1, nextAt: new Date(minute.getTime() + 60_000) });
        return;
      }
      await send(endpoint, d, now, deps);
    }
  });
}

/**
 * Every 5 s: sends what is due. Organisations take turns (LANES_PER_ORG each), endpoints send side by side, and one that is
 * slow never delays the others: the tick returns and its lane finishes on its own. Safe with two processes.
 */
export async function deliveriesTick(now: Date = new Date(), deps?: PinnedDeps): Promise<void> {
  await purge(now);
  const free = LANES - busy.size;
  if (free <= 0) return;
  const due = await db.execute<{ endpoint_id: string; workspace_id: string }>(sql`
    select e.id as endpoint_id, e.workspace_id
    from webhook_deliveries d
    join webhook_endpoints e on e.id = d.endpoint_id and e.status = 'active' and e.direction = 'out'
    join workspaces w on w.id = e.workspace_id and w.deleted_at is null
    where d.status = 'queued' and (d.next_at is null or d.next_at <= ${now.toISOString()}::timestamptz)
    group by e.id, e.workspace_id
    order by min(d.next_at), e.id`);
  // ponytail: every endpoint with something due is listed and sorted here; at 20 an organisation the list stays small.
  const list = [...due].sort((a, b) => (lastTurn.get(a.endpoint_id) ?? 0) - (lastTurn.get(b.endpoint_id) ?? 0));
  const waiting = new Set(list.map((r) => r.endpoint_id));
  for (const id of lastTurn.keys()) if (!waiting.has(id) && !busy.has(id)) lastTurn.delete(id);
  const lanes: Promise<void>[] = [];
  for (const { endpoint_id: id, workspace_id: org } of list) {
    if (lanes.length >= free) break;
    if (busy.has(id) || [...busy.values()].filter((w) => w === org).length >= LANES_PER_ORG) continue;
    busy.set(id, org);
    lastTurn.set(id, ++turns);
    lanes.push(lane(id, org, now, deps).catch((e) => console.error("[webhooks] send", (e as Error).message)).finally(() => busy.delete(id)));
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(lanes), new Promise<void>((r) => (timer = setTimeout(r, TICK_WAIT_MS)))]);
  clearTimeout(timer);
}
