/*
 * 7.6 AC-15: open collab connections are re-checked every 60 seconds and the moment someone is removed (the app sends
 * pg_notify 'pbs_access_changed' with the person's id, see src/server/user-removed.ts). The token is checked only at connect, so
 * without this a removed person's open tab would keep editing. Lives in the collab process: no "server-only" imports (pages.ts can't
 * load here), so the page level is worked out in SQL. It is deliberately the permissive reading (it ignores "restricted" cuts and the
 * client maximum): it never closes someone who still has access, and misses only a cut that lowers them from one non-empty level
 * to another. Opening a page in the app stays exact (pageAccess). A database error keeps connections as they are.
 */
import type postgres from "postgres";
import { atLeast, maxLevel, roleLevel, type Level } from "../src/lib/access";

type Sql = ReturnType<typeof postgres>;
export type Decision = "keep" | "close" | "readonly";
export type Conn = { userId: string; pageId: string; claim: Level; service?: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the person's current access allows, from the claim they connected with. Pure. */
export function decide(claim: Level, now: { personOk: boolean; level: Level | null; pageKnown: boolean }): Decision {
  if (!now.personOk) return "close";
  if (!now.pageKnown) return "keep"; // a meeting id or something else that is not a page: only the person check applies
  if (!now.level) return "close";
  return atLeast(claim, "edit") && !atLeast(now.level, "edit") ? "readonly" : "keep";
}

/** One person on one document: is the person still in, and the best level they have on the page right now. */
export async function accessNow(sql: Sql, userId: string, pageId: string): Promise<{ personOk: boolean; level: Level | null; pageKnown: boolean }> {
  const [u] = await sql<{ id: string; workspace_id: string; role: string; active: boolean; removed_at: Date | null }[]>`select id, workspace_id, role, active, removed_at from users where id = ${userId}`;
  if (!u || !u.active || u.removed_at) return { personOk: false, level: null, pageKnown: false };
  const [page] = await sql<{ workspace_id: string; teamspace_id: string | null; owner_id: string | null }[]>`select workspace_id, teamspace_id, owner_id from pages where id = ${pageId}`;
  if (!page) return { personOk: true, level: null, pageKnown: false };
  if (page.workspace_id !== u.workspace_id) return { personOk: true, level: null, pageKnown: true };
  let level: Level | null = !page.teamspace_id && page.owner_id === userId ? "full" : null;
  if (page.teamspace_id) {
    const [m] = await sql<{ role: string; member_level: Level | null }[]>`
      select m.role, t.member_level from teamspace_members m join teamspaces t on t.id = m.teamspace_id
      where m.user_id = ${userId} and m.teamspace_id = ${page.teamspace_id} and t.archived_at is null`;
    let l = roleLevel(m?.role as never);
    if (l && m.member_level && m.role !== "owner" && !atLeast(m.member_level, l)) l = m.member_level;
    level = maxLevel(level, l);
  }
  const shares = await sql<{ level: Level }[]>`
    with recursive up as (
      select id, parent_id, 0 as depth from pages where id = ${pageId}
      union all select p.id, p.parent_id, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    )
    select s.level from page_shares s
    where s.page_id in (select id from up)
      and (s.expires_at is null or s.expires_at > now())
      and (s.user_id = ${userId}
        or s.team_id in (select tm.team_id from team_members tm join teams t on t.id = tm.team_id where tm.user_id = ${userId} and t.workspace_id = ${u.workspace_id})
        or s.teamspace_id in (select m.teamspace_id from teamspace_members m join teamspaces t on t.id = m.teamspace_id where m.user_id = ${userId} and t.archived_at is null)
        or (s.workspace_wide and ${u.role} <> 'guest'))
    union all
    select l.level from share_links l join share_link_redemptions r on r.link_id = l.id and r.user_id = ${userId}
    where l.page_id in (select id from up) and l.revoked_at is null and (l.expires_at is null or l.expires_at > now())`;
  for (const s of shares) level = maxLevel(level, s.level);
  return { personOk: true, level, pageKnown: true };
}

/** Decisions for a list of connections, one lookup per distinct person and page. Service clients are skipped. Errors keep the connection. */
export async function recheck(sql: Sql, conns: Conn[], cap = 500): Promise<Map<Conn, Decision>> {
  const out = new Map<Conn, Decision>();
  const cache = new Map<string, Awaited<ReturnType<typeof accessNow>> | null>();
  const clientOf = new Map<string, boolean>();
  let lookups = 0;
  for (const c of conns) {
    if (c.service || !UUID.test(c.userId) || !UUID.test(c.pageId)) continue;
    // A member document (its name is the bare page id) is never open to a client: someone made a client since they connected.
    if (!clientOf.has(c.userId)) {
      const [u] = await sql<{ role: string; client_company_id: string | null }[]>`select role, client_company_id from users where id = ${c.userId}`.catch(() => []);
      clientOf.set(c.userId, u?.role === "guest" && u.client_company_id !== null);
    }
    if (clientOf.get(c.userId)) {
      out.set(c, "close");
      continue;
    }
    const key = `${c.userId}:${c.pageId}`;
    if (!cache.has(key)) {
      if (lookups++ >= cap) continue; // the next tick takes the rest
      cache.set(key, await accessNow(sql, c.userId, c.pageId).catch((e) => (console.error("[access-recheck]", (e as Error).message), null)));
    }
    const now = cache.get(key);
    if (now) out.set(c, decide(c.claim, now));
  }
  return out;
}

type ConnLike = { context?: { userId?: string; level?: Level; service?: string | null }; readOnly: boolean; close(e?: { code: number; reason: string }): void };
type Hp = { documents: Map<string, { connections: Map<ConnLike, unknown> }> };

/** Applies a recheck to every open Hocuspocus connection (all of one person's, when `onlyUser` is given). Returns what it did. */
export async function recheckHocuspocus(sql: Sql, hp: Hp, onlyUser?: string): Promise<{ closed: number; readonly: number }> {
  const items: (Conn & { conn: ConnLike })[] = [];
  for (const [name, doc] of hp.documents)
    for (const conn of doc.connections.keys()) {
      const c = conn.context;
      if (c?.userId && c.level && (!onlyUser || c.userId === onlyUser)) items.push({ userId: c.userId, pageId: name, claim: c.level, service: c.service, conn });
    }
  const decisions = await recheck(sql, items);
  let closed = 0;
  let ro = 0;
  for (const it of items) {
    const d = decisions.get(it);
    if (d === "close") (it.conn.close({ code: 4403, reason: "Your access to this page was removed." }), closed++);
    else if (d === "readonly" && !it.conn.readOnly) ((it.conn.readOnly = true), ro++);
  }
  return { closed, readonly: ro };
}

/** Every 60 s, plus at once when the app announces a change for one person. */
export function startAccessRecheck(sql: Sql, hp: Hp, every = 60_000) {
  let busy = false;
  const run = async (user?: string) => {
    if (busy && !user) return;
    busy = true;
    try {
      await recheckHocuspocus(sql, hp, user);
    } catch (e) {
      console.error("[access-recheck]", (e as Error).message);
    } finally {
      busy = false;
    }
  };
  void sql.listen("pbs_access_changed", (id) => void run(UUID.test(id) ? id : undefined)).catch((e) => console.error("[access-recheck] listen", (e as Error).message));
  return setInterval(() => void run(), every).unref();
}
