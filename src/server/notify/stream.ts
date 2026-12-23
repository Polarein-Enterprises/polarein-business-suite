/*
 * 7.7 SN-5: the live unread count. One Postgres LISTEN on `pbs_notify` per process (the payload is a user id, set by the
 * notify_changed trigger), fanned out in memory to that user's open streams. Never one DB connection per client.
 * `unreadCount` is the Inbox's own rule: unread, not archived, only pages the person can still open (items on a trashed page stay, as in the list).
 */
import postgres from "postgres";
import { and, eq, isNull, desc } from "drizzle-orm";
import { db, schema } from "../db";
import { COUNT_CAP, firstVisible } from "./visible";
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

/** My unread items; COUNT_CAP stands for "that many or more" (shown as "99+"). Read newest first, a chunk at a time, until known. */
export async function unreadCount(user: CurrentUser): Promise<number> {
  const n = schema.notifications;
  let count = 0;
  for (let at = 0; ; at += 500) {
    const rows = await db
      .select({ id: n.id, pageId: n.pageId, kind: n.kind, detail: n.detail, params: n.params })
      .from(n)
      .where(and(eq(n.userId, user.id), isNull(n.readAt), isNull(n.archivedAt)))
      .orderBy(desc(n.createdAt), n.id)
      .limit(500)
      .offset(at);
    count += (await firstVisible(user, rows, COUNT_CAP - count)).length;
    if (count >= COUNT_CAP || rows.length < 500) return count;
  }
}
