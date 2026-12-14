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

type Row = { id: string; parent_id: string | null; teamspace_id: string | null; owner_id: string | null; title: string; icon_emoji: string | null; kind: string; access_restricted: boolean; last_edited_at: Date | string | null; hit: boolean };

/** Up to 20 live pages and tables whose title contains `q` (all of them, recent first, when it's empty). Table rows are left out, as in the sidebar. */
export async function searchPages(q: unknown): Promise<SearchHit[]> {
  const query = z.string().max(200).catch("").parse(q).trim();
  const user = await getCurrentUser();
  const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  // ponytail: 200 matches before the access filter; someone who can open few of them may see fewer than 20.
  const rows = await db.execute<Row>(sql`
    with recursive hits as (
      select p.id from pages p
      where p.workspace_id = ${user.workspaceId} and p.deleted_at is null and p.title ilike ${pattern}
        and p.kind <> 'synced'
        and not (p.kind = 'database' and coalesce(p.props->>'inline', '') = 'true')
        and not exists (select 1 from pages d where d.id = p.parent_id and d.kind = 'database')
      order by p.last_edited_at desc nulls last
      limit 200
    ), up as (
      select id, parent_id, teamspace_id, owner_id, title, icon_emoji, kind, access_restricted, last_edited_at, true as hit
      from pages where id in (select id from hits)
      union
      select p.id, p.parent_id, p.teamspace_id, p.owner_id, p.title, p.icon_emoji, p.kind, p.access_restricted, p.last_edited_at, false
      from pages p join up on p.id = up.parent_id
    ) select * from up`);
  const levels = await pageLevels(user, [...rows].map((r) => ({ id: r.id, parentId: r.parent_id, teamspaceId: r.teamspace_id, ownerId: r.owner_id, kind: r.kind, accessRestricted: r.access_restricted })));
  const list: SearchRow[] = [...rows].map((r) => ({ id: r.id, parentId: r.parent_id, title: r.title, iconEmoji: r.icon_emoji, kind: r.kind, lastEditedAt: r.last_edited_at ? new Date(r.last_edited_at) : null, hit: r.hit }));
  return pickHits(list, levels);
}
