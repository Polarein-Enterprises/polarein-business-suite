"use server";
/*
 * Quick search for the command palette (workspace-plan 2C, SN-3): page titles only, full text waits for 7.7.
 * Access as the sidebar: pageLevels over each hit and all its ancestors, so a restricted page (the salary
 * table) never shows to someone who can't open it. View as applies through getCurrentUser.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { pickHits, type SearchHit, type SearchRow } from "@/lib/search";
import { db } from "./db";
import { pageLevels } from "./pages";
import { getCurrentUser } from "./session";
import { searchMeetings } from "./meetings/service";
import { clock } from "@/lib/meetings/transcript";

type Row = { id: string; parent_id: string | null; teamspace_id: string | null; owner_id: string | null; title: string; icon_emoji: string | null; kind: string; access_restricted: boolean; last_edited_at: Date | string | null; hit: boolean };

/** Up to 20 live pages and tables whose title contains `q` (all of them, recent first, when it's empty). Table rows are left out, as in the sidebar. */
export async function searchPages(q: unknown, favoritesOnly: unknown = false): Promise<SearchHit[]> {
  const fav = favoritesOnly === true;
  const query = z.string().max(200).catch("").parse(q).trim();
  const user = await getCurrentUser();
  const pageHits = await searchPageTitles(query, user, fav);
  if (!query || fav) return pageHits; // meetings have no favorites
  // 7.3 MT-12: meetings the person can open, by title, notes, summary or transcript (/p/<id> opens them in Meetings).
  const meetings = await searchMeetings(user, query, 5).catch(() => []);
  const where = (m: (typeof meetings)[number]) => ((m.where === "Transcript" || m.where === "Speaker") && m.atMs !== null ? `Meeting · ${m.where} at ${clock(m.atMs)}` : `Meeting · ${m.where}`);
  return [...pageHits, ...meetings.map((m) => ({ id: m.id, title: m.title, iconEmoji: "🎙️", kind: "meeting", parent: where(m), href: m.segmentId ? `/meetings/${m.id}?seg=${m.segmentId}&q=${encodeURIComponent(query)}` : `/meetings/${m.id}` }))];
}

async function searchPageTitles(query: string, user: Awaited<ReturnType<typeof getCurrentUser>>, onlyFavorites = false): Promise<SearchHit[]> {
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const merged = new Map<string, SearchRow>();
  const levelInputs = new Map<string, { id: string; parentId: string | null; teamspaceId: string | null; ownerId: string | null; kind: string; accessRestricted: boolean }>();

  // Page through candidate matches so heavy access restrictions don't starve results below 20 hits. The sort ends on
  // the unique id, so offset pages never skip or repeat a page that shares an edit time.
  // ponytail: stops after 1000 candidate titles; a person who can open fewer than 20 of the first 1000 matches sees
  // fewer hits. Keyset paging on (last_edited_at, id) or an access-aware SQL filter if that ever happens.
  for (let offset = 0; offset < 1000; offset += 200) {
    const rows = await db.execute<Row>(sql`
      with recursive hits as (
        select p.id from pages p
        where p.workspace_id = ${user.workspaceId} and p.deleted_at is null and p.title ilike ${pattern}
          and p.kind not in ('synced', 'meeting')
          and (${!onlyFavorites} or p.id in (select f.page_id from favorites f where f.user_id = ${user.id}))
          and not (p.kind = 'database' and coalesce(p.props->>'inline', '') = 'true')
          and not exists (select 1 from pages d where d.id = p.parent_id and d.kind = 'database')
        order by p.last_edited_at desc nulls last, p.id
        limit 200 offset ${offset}
      ), up as (
        select id, parent_id, teamspace_id, owner_id, title, icon_emoji, kind, access_restricted, last_edited_at, true as hit
        from pages where id in (select id from hits)
        union
        select p.id, p.parent_id, p.teamspace_id, p.owner_id, p.title, p.icon_emoji, p.kind, p.access_restricted, p.last_edited_at, false
        from pages p join up on p.id = up.parent_id
      ) select * from up`);
    const batch = [...rows];
    let hitCount = 0;
    for (const r of batch) {
      if (r.hit) hitCount++;
      levelInputs.set(r.id, { id: r.id, parentId: r.parent_id, teamspaceId: r.teamspace_id, ownerId: r.owner_id, kind: r.kind, accessRestricted: r.access_restricted });
      const prev = merged.get(r.id);
      merged.set(r.id, {
        id: r.id,
        parentId: r.parent_id,
        title: r.title,
        iconEmoji: r.icon_emoji,
        kind: r.kind,
        lastEditedAt: r.last_edited_at ? new Date(r.last_edited_at) : null,
        hit: Boolean(prev?.hit || r.hit),
      });
    }
    const levels = await pageLevels(user, [...levelInputs.values()]);
    const visible = pickHits([...merged.values()], levels);
    if (visible.length >= 20 || hitCount < 200) return visible;
  }
  const levels = await pageLevels(user, [...levelInputs.values()]);
  return pickHits([...merged.values()], levels);
}
