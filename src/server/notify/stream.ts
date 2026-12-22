/*
 * 7.7 SN-5: the live unread count. One Postgres LISTEN on `pbs_notify` per process (the payload is a user id, set by the
 * notify_changed trigger), fanned out in memory to that user's open streams. Never one DB connection per client.
 * `unreadCount` is the Inbox's own rule: unread, not archived, page not deleted, and for a client only pages they can still open.
 */
import postgres from "postgres";
import { and, eq, isNull, sql } from "drizzle-orm";
import { isClient } from "@/lib/access";
import { db, schema } from "../db";
import { pageLevels } from "../pages";
import type { CurrentUser } from "../session";

type Fn = () => void;
type Listen = (channel: string, on: (payload: string) => void) => Promise<unknown>;

/** user id -> callbacks. `emit` is what the LISTEN callback calls; a payload that is not a known user does nothing. */
export function createFanout() {
  const subs = new Map<string, Set<Fn>>();
  return {
    subscribe(userId: string, fn: Fn) {
      const set = subs.get(userId) ?? new Set<Fn>();
      subs.set(userId, set.add(fn));
      return () => {
        set.delete(fn);
        if (!set.size && subs.get(userId) === set) subs.delete(userId);
      };
    },
    emit: (userId: string) => subs.get(userId)?.forEach((f) => f()),
    size: () => [...subs.values()].reduce((n, s) => n + s.size, 0),
  };
}

/** The only thing a stream ever sends: the count (and an id the browser echoes back as Last-Event-ID). */
export const frame = (unread: number) => `id: ${unread}\ndata: ${JSON.stringify({ unread })}\n\n`;

type Hub = { fan: ReturnType<typeof createFanout>; ready: Promise<unknown>; pg: postgres.Sql };
const g = globalThis as unknown as { notifyHub?: Hub };

function hub(listen?: Listen): Hub {
  if (g.notifyHub && !listen) return g.notifyHub;
  const fan = createFanout();
  const pg = postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs", { max: 1, connection: { application_name: "pbs-notify-stream" } });
  const ready = (listen ?? ((c, on) => pg.listen(c, on)))("pbs_notify", (uid) => fan.emit(uid)).catch((e) => {
    g.notifyHub = undefined; // the next subscriber retries
    void pg.end();
    throw e;
  });
  return (g.notifyHub = { fan, ready, pg });
}

/** Calls `fn` when a notification of this user is added, read, unread or archived in any process. Resolves once listening. */
export async function onUnreadChange(userId: string, fn: Fn): Promise<() => void> {
  const h = hub();
  const off = h.fan.subscribe(userId, fn);
  try {
    await h.ready;
  } catch (e) {
    off();
    throw e;
  }
  return off;
}

/** Closes the process's LISTEN connection (tests; a server never calls it). */
export async function closeHub() {
  const h = g.notifyHub;
  g.notifyHub = undefined;
  await h?.pg.end();
}

export async function unreadCount(user: CurrentUser): Promise<number> {
  const n = schema.notifications;
  const base = and(eq(n.userId, user.id), isNull(n.readAt), isNull(n.archivedAt), isNull(schema.pages.deletedAt));
  if (!isClient(user)) {
    const [r] = await db.select({ c: sql<number>`count(*)::int` }).from(n).leftJoin(schema.pages, eq(schema.pages.id, n.pageId)).where(base);
    return r.c;
  }
  // 7.6: a client counts only items whose page they can still open (the same filter as listNotifications).
  const rows = await db
    .select({ pageId: n.pageId, parentId: schema.pages.parentId, teamspaceId: schema.pages.teamspaceId, ownerId: schema.pages.ownerId, kind: schema.pages.kind, accessRestricted: schema.pages.accessRestricted })
    .from(n)
    .leftJoin(schema.pages, eq(schema.pages.id, n.pageId))
    .where(base);
  const pg = rows.filter((r) => r.pageId && r.kind).map((r) => ({ id: r.pageId!, parentId: r.parentId, teamspaceId: r.teamspaceId, ownerId: r.ownerId, kind: r.kind!, accessRestricted: r.accessRestricted! }));
  const levels = await pageLevels(user, [...new Map(pg.map((p) => [p.id, p])).values()]);
  return rows.filter((r) => r.pageId && levels.get(r.pageId)).length;
}
