/*
 * 7.9 AU-10, AU-11: what the phone and WhatsApp connectors share: the address, the claim on a call or message, who it runs as,
 * and finding the client by phone number. Phone numbers are personal data: never in a log line, an error or console output.
 * No "server-only" import.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { resolveAppOrigin } from "../../lib/app-url";
import { canManageOrg } from "../../lib/org";
import { accessNow } from "../access-sql";
import { db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";
import type { PinnedDeps } from "../net/pinned-request";
import { logEvent, type Connection } from "./connections";
import type { ConnectorKey } from "./registry";

const { connections: c, connectorEvents: ev, pages, users, workspaces } = schema;

/** Where outbound calls go. Production leaves it empty; tests point it at a local fake. */
export const outbound: PinnedDeps = {};

const TOKEN = /^[A-Za-z0-9_-]{32,100}$/;
export const hashAddress = (token: string) => createHash("sha256").update(token).digest("hex");
export const newAddressToken = () => randomBytes(32).toString("base64url");
/** The address a provider calls. APP_URL, never the request's Host header. */
export function connectorAddress(path: "phone" | "whatsapp", token: string) {
  return `${resolveAppOrigin("localhost:3100") ?? ""}/api/connectors/${path}/${token}`;
}

export const answer = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Runs `fn` inside the organisation of the live connection behind this address, or null when there is none. */
export async function atAddress<T>(token: string, keys: ConnectorKey[], fn: (connection: Connection) => Promise<T>): Promise<T | null> {
  if (!TOKEN.test(token)) return null;
  const [found] = await asSystem(() =>
    db.select({ c }).from(c).innerJoin(workspaces, and(eq(workspaces.id, c.workspaceId), isNull(workspaces.deletedAt))).where(eq(c.tokenHash, hashAddress(token))),
  );
  if (!found || found.c.status === "disconnected" || !keys.includes(found.c.connectorKey)) return null;
  return withWorkspace(found.c.workspaceId, () => fn(found.c));
}

/** The person who connected it, if they are still an owner or admin who can write to the table. Checked at every run. */
export async function runsAs(connection: Connection, tableId: string) {
  if (!connection.createdBy) return null;
  const [user] = await db.select().from(users).where(and(eq(users.id, connection.createdBy), eq(users.workspaceId, connection.workspaceId)));
  if (!user?.active || user.removedAt || !canManageOrg(user.role)) return null;
  const access = await accessNow((db as unknown as { $client: Sql }).$client, user.id, tableId);
  return !access.trashed && (access.level === "full" || access.level === "edit") ? user : null;
}

const digits = (s: string) => s.replace(/\D/g, "").replace(/^0+/, "");
/** The same number, one side perhaps without the country code. Two full international numbers must be equal. */
export function samePhone(a: string, b: string): boolean {
  const x = digits(a);
  const y = digits(b);
  if (x.length < 7 || y.length < 7) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length === 10 && long.endsWith(short);
}

/**
 * The one live row of the clients table with this number (and, with `optInPropId`, the box ticked). None or several: null,
 * so a message or call is never put on the wrong client.
 */
export async function clientByPhone(workspaceId: string, tableId: string, phonePropId: string, number: string, optInPropId?: string): Promise<{ id: string; title: string; locked: boolean } | null> {
  const tail = digits(number).slice(-7);
  if (tail.length < 7) return null;
  const cell = sql<string>`${pages.props}->>${phonePropId}::text`;
  const rows = await db
    .select({ id: pages.id, title: pages.title, options: pages.pageOptions, phone: cell })
    .from(pages)
    .where(and(
      eq(pages.workspaceId, workspaceId), eq(pages.parentId, tableId), isNull(pages.deletedAt),
      sql`regexp_replace(${cell}, '[^0-9]', '', 'g') like ${`%${tail}`}`,
      optInPropId ? sql`${pages.props}->${optInPropId}::text = 'true'::jsonb` : undefined,
    ))
    .limit(50);
  const hits = rows.filter((r) => samePhone(r.phone, number));
  return hits.length === 1 ? { id: hits[0]!.id, title: hits[0]!.title, locked: Boolean(hits[0]!.options?.locked) } : null;
}

/* Claims: one connector_events "ok" line per call or message id, saved before the work. --------------------------------- */

const STALE_MS = 15 * 60_000;
const mine = (connectionId: string, key: string) => and(eq(ev.connectionId, connectionId), eq(ev.externalEventId, key), eq(ev.status, "ok"));

/** "mine": go on. "done": handled already. "busy": another request is on it. A claim left by a crash is taken over. */
export async function claim(connectionId: string, key: string, pending: string): Promise<"mine" | "done" | "busy"> {
  if ((await logEvent({ connectionId, direction: "in", status: "ok", summary: pending, externalEventId: key })) === "new") return "mine";
  const [line] = await db.select({ id: ev.id, summary: ev.summary, at: ev.at }).from(ev).where(mine(connectionId, key));
  if (!line) return "busy";
  if (line.summary !== pending) return "done";
  if (Date.now() - line.at.getTime() < STALE_MS) return "busy";
  const taken = await db.update(ev).set({ at: new Date() }).where(and(eq(ev.id, line.id), sql`${ev.at} < ${new Date(Date.now() - STALE_MS).toISOString()}::timestamptz`)).returning({ id: ev.id });
  return taken.length ? "mine" : "busy";
}
export async function finishClaim(connectionId: string, key: string, summary: string, rowIds: string[] = []) {
  await db.update(ev).set({ summary, rowIds }).where(mine(connectionId, key));
}
/** The work failed: the provider's retry may try again. */
export async function releaseClaim(connectionId: string, key: string) {
  await db.delete(ev).where(mine(connectionId, key));
}
