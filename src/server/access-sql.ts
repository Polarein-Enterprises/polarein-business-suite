/*
 * The one SQL rule for "what can this person do on this page right now", for code that can't load pages.ts (it is "server-only"):
 * the collab process (access recheck, client documents) and the 7.7 delivery code (notify, push, email). Plain postgres.js, no
 * "server-only" imports. It reads the same inputs as pageAccess in src/server/pages.ts and feeds them to the same pure rule
 * (effectiveAccess in src/lib/access.ts): teamspace role capped by the teamspace's member level, shares to the person, their
 * teamspaces, their teams and the whole workspace (never for guests), expiry, restricted pages and rows, "Anyone with the link"
 * redemptions (when the organisation allows public links), and a guest's exact-share rule. access-sql.db.test.ts holds the two together.
 * Trashed pages keep their level (as pageAccess does) and are flagged `trashed`; callers that only want live pages check it.
 */
import type postgres from "postgres";
import { atLeast, effectiveAccess, maxLevel, roleLevel, type ChainNode, type Level } from "../lib/access";

type Sql = ReturnType<typeof postgres>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AccessNow = { personOk: boolean; pageKnown: boolean; trashed: boolean; level: Level | null };

/** The pages (of `ids`) this client may open: a live share on exactly that page, for them or a group of theirs; never a table or a row. */
export async function openPagesOf(sql: Sql, userId: string, ids: string[]): Promise<Set<string>> {
  const list = ids.filter((i) => UUID.test(i));
  if (!list.length) return new Set();
  // A meeting's page follows the meeting's own rule (ended and partial shares open nothing).
  const meetingIds = (await sql<{ id: string }[]>`select id from pages where id = any(${list}::uuid[]) and kind = 'meeting' and deleted_at is null`).map((r) => r.id);
  const levels = meetingIds.length ? await (await import("./meetings/core")).meetingPageLevels(userId, meetingIds) : null;
  const open = meetingIds.filter((id) => levels!.get(id));
  const rows = await sql<{ id: string }[]>`
    select p.id from pages p
    left join pages par on par.id = p.parent_id
    where p.id = any(${list}::uuid[]) and p.deleted_at is null and p.kind not in ('database', 'meeting') and (par.kind is null or par.kind <> 'database')
      and p.workspace_id = (select workspace_id from users where id = ${userId})
      and exists (select 1 from page_shares s where s.page_id = p.id and (s.expires_at is null or s.expires_at > now())
        and (s.user_id = ${userId} or s.team_id in (select tm.team_id from team_members tm join teams t on t.id = tm.team_id and t.kind = 'clients' where tm.user_id = ${userId})))`;
  return new Set([...open, ...rows.map((r) => r.id)]);
}

/**
 * personOk: the person is an active member (not removed). pageKnown: the page exists. level: their level on it in their own
 * organisation, or null. A guest (client) has only the exact-share rule, so a guest's level is "view" or null here (whether they
 * may open it is what every caller needs).
 */
export async function accessNow(sql: Sql, userId: string, pageId: string): Promise<AccessNow> {
  const none = { level: null, trashed: false };
  if (!UUID.test(userId)) return { personOk: false, pageKnown: false, ...none };
  const [u] = await sql<{ workspace_id: string; role: string; active: boolean; removed_at: Date | null; org_deleted?: boolean }[]>`
    select workspace_id, role, active, removed_at, (select deleted_at is not null from workspaces where workspaces.id = users.workspace_id) as org_deleted
    from users where id = ${userId}`;
  // A deleted organisation is its owners' only (org-lifecycle.ts closedByDeletion).
  if (!u?.active || u.removed_at || (u.org_deleted && u.role !== "owner")) return { personOk: false, pageKnown: false, ...none };
  if (!UUID.test(pageId)) return { personOk: true, pageKnown: false, ...none };
  const [pg] = await sql<{ workspace_id: string; teamspace_id: string | null; owner_id: string | null; deleted_at: Date | null; kind: string }[]>`
    select workspace_id, teamspace_id, owner_id, deleted_at, kind from pages where id = ${pageId}`;
  if (!pg) return { personOk: true, pageKnown: false, ...none };
  const trashed = Boolean(pg.deleted_at);
  if (pg.workspace_id !== u.workspace_id) return { personOk: true, pageKnown: true, trashed, level: null };
  let meeting: Level | null | undefined;
  if (pg.kind === "meeting") {
    meeting = await (await import("./meetings/core")).meetingPageLevel(userId, pageId);
    // Null closes it; a guest has the meeting's level and nothing else. A member's level is raised by the page rules below.
    if (meeting !== undefined && (meeting === null || u.role === "guest")) return { personOk: true, pageKnown: true, trashed, level: meeting };
  }
  if (u.role === "guest") return { personOk: true, pageKnown: true, trashed, level: (await openPagesOf(sql, userId, [pageId])).has(pageId) ? "view" : null };

  const chain = await sql<{ id: string; kind: string; access_restricted: boolean }[]>`
    with recursive up as (
      select id, parent_id, kind, access_restricted, 0 as depth from pages where id = ${pageId}
      union all select p.id, p.parent_id, p.kind, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select id, kind, access_restricted from up order by depth`;
  const spaces = await sql<{ teamspace_id: string; role: string; member_level: Level | null }[]>`
    select m.teamspace_id, m.role, t.member_level from teamspace_members m join teamspaces t on t.id = m.teamspace_id
    where m.user_id = ${userId} and t.archived_at is null`;
  const shares = await sql<{ page_id: string; user_id: string | null; teamspace_id: string | null; team_id: string | null; level: Level; workspace_wide: boolean }[]>`
    select s.page_id, s.user_id, s.teamspace_id, s.team_id, s.level, s.workspace_wide from page_shares s
    where s.page_id = any(${chain.map((c) => c.id)}::uuid[]) and (s.expires_at is null or s.expires_at > now())
      and (s.user_id = ${userId} or s.workspace_wide or s.teamspace_id = any(${spaces.map((t) => t.teamspace_id)}::uuid[])
        or s.team_id in (select tm.team_id from team_members tm join teams t on t.id = tm.team_id where tm.user_id = ${userId} and t.workspace_id = ${u.workspace_id}))
      and not exists (select 1 from meeting_share_scopes mss where mss.share_id = s.id and mss.expires_at <= now())`;
  const above = chain.slice(1).filter((c) => c.kind === "meeting" && shares.some((s) => s.page_id === c.id)).map((c) => c.id);
  const closed = above.length ? await (await import("./meetings/core")).closedMeetingPages(userId, above) : new Set<string>();
  const nodes: ChainNode[] = chain.map((c, i) => ({
    id: c.id,
    restricted: c.access_restricted,
    isRow: chain[i + 1]?.kind === "database",
    shares: shares.filter((s) => s.page_id === c.id && !closed.has(c.id)).map((s) => ({ principal: s.workspace_wide ? "ws" : s.user_id ? `user:${s.user_id}` : s.team_id ? `team:${s.team_id}` : `ts:${s.teamspace_id}`, level: s.level })),
  }));
  const own = !pg.teamspace_id && pg.owner_id === userId;
  const m = spaces.find((t) => t.teamspace_id === pg.teamspace_id);
  let base = roleLevel(m?.role as never);
  if (base && m?.member_level && m.role !== "owner" && !atLeast(m.member_level, base)) base = m.member_level;
  let level = effectiveAccess({ chain: nodes, base: own ? "full" : base, keepsBase: own || m?.role === "owner" }).level;

  // A live "Anyone with the link" the person opened lifts them (the page's own link, or its table's for a row that doesn't stop inheriting), if the organisation allows public links.
  if (!trashed) {
    const ids = [chain[0].id, ...(chain[1]?.kind === "database" && !chain[0].access_restricted ? [chain[1].id] : [])];
    const links = await sql<{ level: Level }[]>`
      select l.level from share_links l join share_link_redemptions r on r.link_id = l.id and r.user_id = ${userId}
      where l.page_id = any(${ids}::uuid[]) and l.revoked_at is null and (l.expires_at is null or l.expires_at > now())
        and (select coalesce(w.settings -> 'org.security' -> 'publicLinks', 'true'::jsonb) <> 'false'::jsonb from workspaces w where w.id = ${u.workspace_id})`;
    for (const l of links) level = maxLevel(level, l.level);
  }
  return { personOk: true, pageKnown: true, trashed, level: meeting ? maxLevel(level, meeting) : level };
}

/** Can this person open this live page right now (their organisation, not in Trash)? */
export async function canOpenLivePage(sql: Sql, userId: string, pageId: string): Promise<boolean> {
  const a = await accessNow(sql, userId, pageId);
  return a.personOk && a.pageKnown && !a.trashed && a.level !== null;
}
