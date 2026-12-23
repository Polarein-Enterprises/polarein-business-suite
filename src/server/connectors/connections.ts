/*
 * 7.9 AU-5 connections, their sealed secrets and their log (docs/spec/7.9-build-plan.md section 4). Loaded by the collab process:
 * no "server-only" import, so write audit lines with src/server/audit-write.ts, not audit.ts.
 * Callers have already checked who is asking; every query is scoped to the organisation.
 */
import { refusalDigest } from "../../lib/refusal";
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { translator } from "../../i18n/translator";
import type { Tx } from "../automations/rows";
import { writeAudit } from "../audit-write";
import { db, schema } from "../db";
import type { connections } from "../db/schema";
import { open, seal } from "../secret-box";
import { CONNECTORS, type ConnectorKey } from "./registry";

const { connections: c, connectionSecrets, connectorEvents, webhookEndpoints, users, notifications } = schema;

const say = translator(undefined, "connectors");
/** A refusal whose message is a plain sentence that may be shown: no values, no secrets. */
export class ConnectorError extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
  override name = "ConnectorError";
}
/** At most `max` characters (the columns count characters, not UTF-16 units). */
export const cut = (s: string, max = 300) => Array.from(s).slice(0, max).join("");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Connection = typeof connections.$inferSelect;

export type NewConnection = {
  workspaceId: string;
  key: ConnectorKey;
  name: string;
  createdBy: string;
  /** Sealed as one JSON object into connection_secrets. */
  secrets?: Record<string, string>;
  externalId?: string | null;
  tokenHash?: string | null;
  scopes?: string[];
  reach?: Record<string, unknown>;
  config?: Record<string, unknown>;
};

/** Inserts the connection and its secrets together, and writes the audit line. */
export async function createConnection(input: NewConnection): Promise<Connection> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(c)
      .values({
        workspaceId: input.workspaceId, connectorKey: input.key, name: cut(input.name, 200), createdBy: input.createdBy, externalId: input.externalId ?? null,
        tokenHash: input.tokenHash ?? null, scopes: input.scopes ?? [], reach: input.reach ?? {}, config: input.config ?? {},
      })
      .returning();
    if (input.secrets) await writeSecrets(tx, row!, input.secrets);
    await auditConnection(tx, row!, "connector.connected", input.createdBy);
    return row!;
  });
}

/** Sealed as one JSON object; replaces what was there. */
export async function writeSecrets(tx: Tx, connection: { id: string; workspaceId: string }, secrets: Record<string, string>): Promise<void> {
  const sealed = seal(JSON.stringify(secrets));
  await tx
    .insert(connectionSecrets)
    .values({ connectionId: connection.id, workspaceId: connection.workspaceId, sealed })
    .onConflictDoUpdate({ target: connectionSecrets.connectionId, set: { sealed, updatedAt: new Date() } });
}

export async function auditConnection(tx: Tx, row: Connection, action: string, actorId: string): Promise<void> {
  const [who] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actorId));
  await writeAudit(tx, { workspaceId: row.workspaceId, actorId, actorLabel: who?.name ?? null, action, targetType: "connection", targetId: row.id, targetLabel: row.name, detail: { connector: row.connectorKey } });
}

/** The opened secrets, or null when there are none (disconnected). Never put the result in a response, log or error. */
export async function readSecrets<T extends Record<string, string> = Record<string, string>>(connectionId: string): Promise<T | null> {
  const [row] = await db
    .select({ sealed: connectionSecrets.sealed })
    .from(connectionSecrets)
    .innerJoin(c, eq(c.id, connectionSecrets.connectionId))
    .where(and(eq(c.id, connectionId), ne(c.status, "disconnected")));
  if (!row) return null;
  try {
    return JSON.parse(open(row.sealed)) as T;
  } catch {
    // APP_SECRET changed, or the stored value is damaged: the admin must connect again.
    await markFailed(connectionId, say("error.secretsUnreadable"), { revoked: true });
    return null;
  }
}

/** A call worked: last_ok_at now, and needs_attention goes back to active. Nothing for a disconnected one. */
export async function markOk(connectionId: string): Promise<void> {
  await db.update(c).set({ status: "active", lastOkAt: new Date(), lastError: null, updatedAt: new Date() }).where(and(eq(c.id, connectionId), ne(c.status, "disconnected")));
}

/** Owners and admins see it in their Inbox, with a link to Settings ▸ Connectors. Pass the transaction of what it reports. */
export async function tellAdmins(tx: Tx, workspaceId: string, sourceId: string, notice: { subject: string; message: string; label: string }): Promise<void> {
  const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), inArray(users.role, ["owner", "admin"]), eq(users.active, true), isNull(users.removedAt)));
  if (!admins.length) return;
  const detail = { ...notice, href: "/settings/organisation/connectors" };
  await tx
    .insert(notifications)
    .values(admins.map((a) => ({ workspaceId, userId: a.id, actorId: null, kind: "connector_attention" as const, sourceId, detail })))
    .onConflictDoNothing();
}

/**
 * A call failed. `sentence` is plain words for the admin. `revoked` (nothing will work until an admin acts: the token is
 * refused, access is gone): needs_attention at once, and the admins are told when it turns so.
 */
export async function markFailed(connectionId: string, sentence: string, opts: { revoked?: boolean } = {}): Promise<void> {
  const mine = and(eq(c.id, connectionId), ne(c.status, "disconnected"));
  await db.transaction(async (tx) => {
    const [before] = await tx.select({ workspaceId: c.workspaceId, name: c.name, status: c.status }).from(c).where(mine).for("update");
    if (!before) return;
    await tx.update(c).set({ lastErrorAt: new Date(), lastError: cut(sentence), updatedAt: new Date(), ...(opts.revoked ? { status: "needs_attention" as const } : {}) }).where(mine);
    if (opts.revoked && before.status === "active")
      await tellAdmins(tx, before.workspaceId, `connector:${connectionId}:${new Date().toISOString().slice(0, 10)}:${cut(sentence, 100)}`, { subject: say("notice.connectorSubject", { name: before.name }), message: cut(sentence), label: say("notice.connectorLabel") });
  });
}

export type LogEvent = ({ connectionId: string } | { endpointId: string }) & {
  direction: "in" | "out";
  status: "ok" | "refused" | "failed";
  /** Cut to 300 characters. Never message content or secrets. */
  summary: string;
  rowIds?: string[];
  /** The other side's id for this call. Only an "ok" line counts as seen. */
  externalEventId?: string | null;
};

/**
 * One line of the connector's log; workspace_id is read from the connection or endpoint. "duplicate": an ok line with this
 * externalEventId is there already (a replay); nothing is written. Pass the transaction to commit it with what it records.
 */
export async function logEvent(event: LogEvent, tx?: Tx): Promise<"new" | "duplicate"> {
  const q = tx ?? db;
  const ofConnection = "connectionId" in event;
  const table = ofConnection ? c : webhookEndpoints;
  const parentId = ofConnection ? event.connectionId : event.endpointId;
  const [parent] = await q.select({ workspaceId: table.workspaceId }).from(table).where(eq(table.id, parentId));
  if (!parent) throw new ConnectorError(say("error.notFound"));
  const added = await q
    .insert(connectorEvents)
    .values({
      workspaceId: parent.workspaceId,
      ...(ofConnection ? { connectionId: parentId } : { endpointId: parentId }),
      direction: event.direction, status: event.status, summary: cut(event.summary), rowIds: event.rowIds ?? [], externalEventId: event.externalEventId ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: connectorEvents.id });
  return added.length ? "new" : "duplicate";
}

/** Revokes the token at the service where it can, then deletes the secrets and marks it disconnected. */
export async function disconnect(user: { id: string; workspaceId: string }, connectionId: string): Promise<void> {
  const mine = UUID.test(connectionId) ? and(eq(c.id, connectionId), eq(c.workspaceId, user.workspaceId)) : sql`false`;
  const [row] = await db.select().from(c).where(mine);
  if (!row) throw new ConnectorError(say("error.notFound"));
  if (row.status === "disconnected") return;
  const info = CONNECTORS[row.connectorKey];
  try {
    await info.revoke?.(row.id);
  } catch (e) {
    // The service is down or refuses: PBS still forgets the token, and the log says what is left to do.
    console.warn("[connectors] revoke failed", row.connectorKey, (e as Error).name);
    await logEvent({ connectionId: row.id, direction: "out", status: "failed", summary: say("log.revokeFailed", { name: info.name }) });
  }
  await db.transaction(async (tx) => {
    await tx.delete(connectionSecrets).where(eq(connectionSecrets.connectionId, row.id));
    await tx.update(c).set({ status: "disconnected", tokenHash: null, lastError: null, updatedAt: new Date() }).where(eq(c.id, row.id));
    await auditConnection(tx, row, "connector.disconnected", user.id);
  });
}

/** The organisation's connection of one kind that is not disconnected (newest), or null. */
export async function activeConnection(workspaceId: string, key: ConnectorKey): Promise<Connection | null> {
  const [row] = await db.select().from(c).where(and(eq(c.workspaceId, workspaceId), eq(c.connectorKey, key), ne(c.status, "disconnected"))).orderBy(desc(c.createdAt), desc(c.id)).limit(1);
  return row ?? null;
}
