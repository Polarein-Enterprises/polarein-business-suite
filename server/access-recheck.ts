/*
 * 7.6 AC-15: open collab connections are re-checked every 60 seconds and the moment someone is removed (the app sends
 * pg_notify 'pbs_access_changed' with the person's id, see src/server/user-removed.ts). The token is checked only at connect, so
 * without this a removed person's open tab would keep editing. Lives in the collab process: no "server-only" imports (pages.ts can't
 * load here), so the page level is worked out in SQL by the one shared rule (src/server/access-sql.ts, the same rule as pageAccess).
 * A database error keeps connections as they are.
 */
import type postgres from "postgres";
import { atLeast, type Level } from "../src/lib/access";
import { accessNow } from "../src/server/access-sql";
import { SESSION_ENDED, SESSION_ENDED_CODE } from "../src/lib/session-end";
import { endedSessions } from "./session-recheck";

type Sql = ReturnType<typeof postgres>;
export type Decision = "keep" | "close" | "readonly";
export type Conn = { userId: string; pageId: string; claim: Level; service?: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the person's current access allows, from the claim they connected with. Pure. */
export function decide(claim: Level, now: { personOk: boolean; level: Level | null; pageKnown: boolean; trashed?: boolean }): Decision {
  if (!now.personOk) return "close";
  if (!now.pageKnown) return "keep"; // a meeting id or something else that is not a page: only the person check applies
  if (!now.level) return "close";
  if (now.trashed) return "readonly"; // no more edits are stored once a page is in Trash
  return atLeast(claim, "edit") && !atLeast(now.level, "edit") ? "readonly" : "keep";
}

/** Lookups run side by side: under the collab pool's 5 connections, so documents still load and save during a pass. */
const PARALLEL = 4;

/** A pass in which nothing gets decided for this long is given up: a query that never answers must not stop all later passes. */
const STALL_MS = 30_000;

/**
 * Decisions for a list of connections, one lookup per distinct person and page. Every pair is decided in this pass (no cap).
 * Service clients are skipped. Errors keep the connection. `decided` hears each one at once; with `stallMs`, a pass that makes
 * no progress for that long rejects and takes up no further pairs.
 */
export async function recheck<C extends Conn>(sql: Sql, conns: C[], decided?: (c: C, d: Decision) => void, stallMs?: number): Promise<Map<C, Decision>> {
  const out = new Map<C, Decision>();
  let stopped = false;
  let progress = () => {};
  const set = (c: C, d: Decision) => {
    if (stopped) return; // an answer that comes after the pass was given up is out of date
    out.set(c, d);
    decided?.(c, d);
  };
  const cache = new Map<string, Promise<Awaited<ReturnType<typeof accessNow>> | null>>();
  const clientOf = new Map<string, Promise<boolean>>();
  const one = async (c: C) => {
    if (c.service || !UUID.test(c.userId) || !UUID.test(c.pageId)) return;
    // A member document (its name is the bare page id) is never open to a client: someone made a client since they connected.
    let client = clientOf.get(c.userId);
    if (!client) {
      client = (async () => {
        const [u] = await sql<{ role: string; client_company_id: string | null }[]>`select role, client_company_id from users where id = ${c.userId}`;
        return u?.role === "guest";
      })().catch(() => false);
      clientOf.set(c.userId, client);
    }
    if (await client) return set(c, "close");
    const key = `${c.userId}:${c.pageId}`;
    let access = cache.get(key);
    if (!access) {
      access = accessNow(sql, c.userId, c.pageId).catch((e) => (console.error("[access-recheck]", (e as Error).message), null));
      cache.set(key, access);
    }
    const now = await access;
    if (now) set(c, decide(c.claim, now));
  };
  let next = 0;
  const all = Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (!stopped && next < conns.length) {
      await one(conns[next++]);
      progress();
    }
  }));
  if (!stallMs) return all.then(() => out);
  let timer: NodeJS.Timeout | undefined;
  const stall = new Promise<never>((_, reject) => {
    progress = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stopped = true;
        reject(new Error(`stalled: nothing decided for ${stallMs} ms, ${out.size} of ${conns.length} done`));
      }, stallMs);
    };
    progress();
  });
  return Promise.race([all.then(() => out), stall]).finally(() => clearTimeout(timer));
}

type ConnLike = { context?: { userId?: string; level?: Level; service?: string | null; session?: string }; readOnly: boolean; heldReadOnly?: boolean; close(e?: { code: number; reason: string }): void };
type Hp = { documents: Map<string, { connections: Map<ConnLike, unknown> }> };

/**
 * Applies a recheck to every open Hocuspocus connection (all of the people's in `only`, when given), each as soon as it is
 * decided. Returns what it did.
 */
export async function recheckHocuspocus(sql: Sql, hp: Hp, only?: string | Set<string>, stallMs?: number): Promise<{ closed: number; readonly: number }> {
  const people = typeof only === "string" ? new Set([only]) : only;
  const items: (Conn & { conn: ConnLike })[] = [];
  const open: { name: string; conn: ConnLike }[] = [];
  for (const [name, doc] of hp.documents)
    for (const conn of doc.connections.keys()) {
      const c = conn.context;
      if (c?.userId && (!people || people.has(c.userId))) open.push({ name, conn });
    }
  let closed = 0;
  // R33-2: the session first. It covers every connection that carries one, client copies too. A database error keeps them.
  const ended = await endedSessions(sql, [...new Set(open.flatMap((o) => (o.conn.context?.session ? [o.conn.context.session] : [])))]).catch((e) => (console.error("[access-recheck] sessions", (e as Error).message), new Set<string>()));
  for (const { name, conn } of open) {
    const c = conn.context!;
    if (c.session && ended.has(c.session)) (conn.close({ code: SESSION_ENDED_CODE, reason: SESSION_ENDED }), closed++);
    else if (c.level) items.push({ userId: c.userId!, pageId: name, claim: c.level, service: c.service, conn });
  }
  let ro = 0;
  await recheck(sql, items, (it, d) => {
    if (d === "close") (it.conn.close({ code: 4403, reason: "Your access to this page was removed." }), closed++);
    else if (d === "readonly" && !it.conn.readOnly) ((it.conn.readOnly = it.conn.heldReadOnly = true), ro++);
    // Only what this recheck made read-only is lifted again: a restore from Trash, or the edit level given back.
    else if (d === "keep" && it.conn.heldReadOnly) it.conn.readOnly = it.conn.heldReadOnly = false;
  }, stallMs);
  return { closed, readonly: ro };
}

/**
 * Every 60 s, plus at once when the app announces a change for one person. One queue and one runner: the announced people
 * (together, ahead of the next full pass) and "everyone" are handled one after the other, so lookups never pile up and a change
 * takes effect within 60 s plus two passes. A pass is about 5 short queries a pair, four pairs at a time (docs/SECURITY.md has
 * the measured time).
 */
export function startAccessRecheck(sql: Sql, hp: Hp, every = 60_000, stallMs = STALL_MS) {
  const announced = new Set<string>();
  let everyone = false;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    while (announced.size || everyone) {
      const only = announced.size ? new Set(announced) : undefined;
      if (only) announced.clear();
      else everyone = false;
      try {
        await recheckHocuspocus(sql, hp, only, stallMs);
      } catch (e) {
        console.error("[access-recheck]", (e as Error).message);
      }
    }
    running = false;
  };
  const all = () => ((everyone = true), void run());
  void sql.listen("pbs_access_changed", (id) => (UUID.test(id) ? (announced.add(id), void run()) : all())).catch((e) => console.error("[access-recheck] listen", (e as Error).message));
  return setInterval(all, every).unref();
}
