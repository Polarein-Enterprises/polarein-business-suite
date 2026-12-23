"use server";

/*
 * 7.9 AU-7 Settings ▸ Connectors ▸ Tally: owners and admins only. Which company, which tables and columns, how often. The
 * agent's token is shown once, in the answer that made it; only its hash is kept.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { translator } from "@/i18n/translator";
import { resolveAppOrigin } from "@/lib/app-url";
import { canManageOrg } from "@/lib/org";
import { activeConnection, auditConnection, createConnection } from "./connectors/connections";
import { hashAddress, newAddressToken } from "./connectors/inbound";
import { requireColumns, requireFree } from "./connectors/setup";
import { DEFAULT_GROUPS, TALLY_FIELDS, TALLY_KINDS, type TallyConfig } from "./connectors/tally";
import { db, schema } from "./db";
import { AppError } from "./pages";
import { getCurrentUser } from "./session";

const say = translator(undefined, "connectors");
const { connections: c } = schema;

async function requireTallyAdmin() {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", say("error.adminsOnly"));
  return me;
}

const table = z.strictObject({ tableId: z.uuid(), keyPropId: z.uuid(), fields: z.record(z.string(), z.uuid()) });
const input = z.strictObject({
  company: z.string().trim().min(1).max(200),
  everyMinutes: z.number().int().min(15).max(1440),
  groups: z.array(z.string().trim().min(1).max(200)).min(1).max(100).default(DEFAULT_GROUPS),
  tables: z.strictObject({ ledgers: table.optional(), bills: table.optional(), receipts: table.optional() }),
  /** The admin has seen how many amounts are held back and lets them go to 0. */
  confirmHeld: z.boolean().optional(),
});

/** Checks every chosen table and column as this person, and returns what is stored. */
async function checked(me: { id: string; workspaceId: string }, value: unknown): Promise<TallyConfig> {
  const parsed = input.safeParse(value);
  const kinds = parsed.success ? TALLY_KINDS.filter((k) => parsed.data.tables[k]) : [];
  if (!parsed.success || !kinds.length) throw new AppError("VALIDATION", say("error.invalid"));
  for (const kind of kinds) {
    const t = parsed.data.tables[kind]!;
    const targets = Object.values(t.fields);
    if (Object.keys(t.fields).some((f) => !Object.hasOwn(TALLY_FIELDS[kind], f)) || new Set([t.keyPropId, ...targets]).size !== targets.length + 1) throw new AppError("VALIDATION", say("error.badColumn"));
    await requireColumns(me, t.tableId, [[t.keyPropId, ["text"]], ...Object.entries(t.fields).map(([f, propId]): [string, string[]] => [propId, TALLY_FIELDS[kind][f]!])]);
  }
  const { confirmHeld: _, ...config } = parsed.data;
  return config;
}
const reach = (config: TallyConfig) => ({ tables: [...new Set(TALLY_KINDS.flatMap((k) => config.tables[k]?.tableId ?? []))] });
const address = () => resolveAppOrigin("localhost:3100") ?? "";

export async function connectTally(value: z.input<typeof input>): Promise<{ id: string; token: string; url: string }> {
  const me = await requireTallyAdmin();
  const config = await checked(me, value);
  await requireFree(me.workspaceId, "tally");
  const token = newAddressToken();
  const row = await createConnection({ workspaceId: me.workspaceId, key: "tally", name: config.company, createdBy: me.id, tokenHash: hashAddress(token), reach: reach(config), config });
  return { id: row.id, token, url: address() };
}

async function requireTally(workspaceId: string, id: string) {
  const row = await activeConnection(workspaceId, "tally");
  if (!row || row.id !== id) throw new AppError("NOT_FOUND", say("error.notFound"));
  return row;
}

/** Rows are written as whoever saved this, checked again each time. */
export async function updateTally(connectionId: string, value: z.input<typeof input>): Promise<void> {
  const me = await requireTallyAdmin();
  const row = await requireTally(me.workspaceId, connectionId);
  const config = await checked(me, value);
  const before = row.config as TallyConfig;
  // Only the confirmation lets the held amounts through, for a day. Any other save leaves them waiting, and flagged.
  const confirmed = value.confirmHeld === true && Boolean(before.held);
  const waiting = confirmed ? undefined : before.held;
  const allowSettleUntil = confirmed ? new Date(Date.now() + 86_400_000).toISOString() : before.allowSettleUntil;
  await db.transaction(async (tx) => {
    await tx.update(c).set({ name: config.company, config: { ...config, allowSettleUntil, held: waiting }, reach: reach(config), createdBy: me.id, ...(waiting ? {} : { status: "active", lastError: null }), updatedAt: new Date() }).where(eq(c.id, row.id));
    await auditConnection(tx, row, "connector.tables_changed", me.id);
  });
}

/** A new token; the old one stops at once. */
export async function rotateTallyToken(connectionId: string): Promise<{ token: string }> {
  const me = await requireTallyAdmin();
  const row = await requireTally(me.workspaceId, connectionId);
  const token = newAddressToken();
  await db.transaction(async (tx) => {
    await tx.update(c).set({ tokenHash: hashAddress(token), updatedAt: new Date() }).where(eq(c.id, row.id));
    await auditConnection(tx, row, "connector.token_rotated", me.id);
  });
  return { token };
}

export async function tallySettings(): Promise<{ url: string; connection: { id: string; status: string; lastOkAt: Date | null; lastError: string | null; config: TallyConfig } | null }> {
  const me = await requireTallyAdmin();
  const row = await activeConnection(me.workspaceId, "tally");
  return { url: address(), connection: row ? { id: row.id, status: row.status, lastOkAt: row.lastOkAt, lastError: row.lastError, config: row.config as TallyConfig } : null };
}
