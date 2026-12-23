import "server-only";
/*
 * Reads and shared writes for the page tools (PageView, history, templates, export, import).
 * Access always goes through requirePage / requireTeamspace (src/server/pages.ts).
 */
import { asc, eq, inArray, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { pageDefaultsFromSettings, readPageOptions, type PageOptions } from "@/lib/page-options";
import { isClient } from "@/lib/access";
import { db, schema } from "./db";
import { AppError, lastSiblingPosition, myTeamspaceIds, openPageIds, pageLevels, requirePage, requireTeamspace } from "./pages";
import type { CurrentUser } from "./session";
import { homeUnder } from "./page-tree";
import { lockRows } from "./table-engine";

const { pages, pageDocs, users } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Home = { teamspaceId: string | null; ownerId: string | null };

/**
 * Pages whose body links to or mentions this one (/p/<id> links, mention ids): any body holding the id.
 * The ids in each body are indexed (docs/migrations/7.9-tables.sql).
 */
export async function getBacklinks(user: CurrentUser, pageId: string) {
  const tsIds = await myTeamspaceIds(user);
  const rows = await db.execute<{ id: string; title: string; icon_emoji: string | null }>(sql`
    select p.id, p.title, p.icon_emoji from pages p
    where p.id in (select pbs_linking_pages(${user.workspaceId}::uuid, ${pageId})) and p.id <> ${pageId} and p.deleted_at is null and p.workspace_id = ${user.workspaceId}
      and (p.teamspace_id in (select unnest(${sql.raw(`'{${tsIds.join(",")}}'::uuid[]`)})) or (p.teamspace_id is null and p.owner_id = ${user.id}))
    order by p.title limit 200`);
  // Titles only of the linking pages they can open.
  const open = await openPageIds(user, [...rows].map((r) => r.id));
  return [...rows].filter((r) => open.has(r.id)).slice(0, 100).map((r) => ({ id: r.id, title: r.title, iconEmoji: r.icon_emoji }));
}

/** Everything PageView needs beyond getPage: options, the defaults (person's over workspace's), cover, backlinks, last edit. */
export async function getPageExtras(user: CurrentUser, page: typeof pages.$inferSelect) {
  const [backlinks, [editor], [ws]] = await Promise.all([
    getBacklinks(user, page.id),
    page.lastEditedBy ? db.select({ name: users.name }).from(users).where(eq(users.id, page.lastEditedBy)) : [undefined],
    db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, user.workspaceId)),
  ]);
  // 7.4: a view, debounced to one per person per 30 minutes (src/server/analytics.ts). Never holds up or fails the page.
  void import("./analytics").then((m) => m.recordPageView(user.id, page.id, ws?.settings)).catch((e) => console.warn("[analytics] view not recorded:", e instanceof Error ? e.message : e));
  return {
    options: readPageOptions(page.pageOptions),
    defaults: pageDefaultsFromSettings(user.settings, ws?.settings),
    cover: { url: page.coverUrl, position: page.coverPosition },
    backlinks,
    lastEdited: page.lastEditedAt ? { name: editor?.name ?? null, at: page.lastEditedAt.toISOString() } : null,
  };
}
export type PageExtras = Awaited<ReturnType<typeof getPageExtras>>;

/** The page and its live subpages, parents first, siblings in order. Only descends through plain pages: tables and their rows stay out. */
export async function pageSubtree(rootId: string, withSubpages = true) {
  const tree = await db.execute<{ id: string; d: number }>(sql`
    with recursive sub as (select id, 0 as d from pages where id = ${rootId}
      union all select p.id, sub.d + 1 from pages p join sub on p.parent_id = sub.id
        where ${withSubpages} and p.deleted_at is null and p.kind = 'page' and sub.d < 50)
    select id, d from sub`);
  const depth = new Map([...tree].map((r) => [r.id, r.d]));
  if (!depth.size) return [];
  const ids = [...depth.keys()];
  const [rows, docs] = await Promise.all([
    db.select().from(pages).where(inArray(pages.id, ids)).orderBy(sql`${pages.position} collate "C"`),
    db.select().from(pageDocs).where(inArray(pageDocs.pageId, ids)),
  ]);
  const state = new Map(docs.map((d) => [d.pageId, d.state]));
  // Stable sort keeps the position order within each depth.
  return rows.map((r) => ({ ...r, state: state.get(r.id) ?? null })).sort((a, b) => depth.get(a.id)! - depth.get(b.id)!);
}

/** Where new pages go: under a page, at the top of a teamspace, or in my My pages. */
export async function resolveHome(user: CurrentUser, target: { teamspaceId?: string | null; parentId?: string | null }): Promise<Home> {
  if (target.parentId) {
    const parent = await requirePage(user, target.parentId);
    if (parent.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
    if (parent.kind === "database") throw new AppError("VALIDATION", "Add rows to a table from the table itself.");
    return { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
  }
  if (target.teamspaceId) {
    await requireTeamspace(user, target.teamspaceId);
    return { teamspaceId: target.teamspaceId, ownerId: null };
  }
  return { teamspaceId: null, ownerId: user.id };
}

export type NewPage = { id: string; parentId: string | null; title: string; iconEmoji: string | null; coverUrl: string | null; coverPosition: number; options: PageOptions; state: Uint8Array | null };

/**
 * Inserts pages (parents first) with their bodies. Top-level ones (parentId null) go under `parentId`,
 * after its last child; the rest keep their order under their new parent. Returns the first page's id.
 */
export async function insertPages(tx: Tx, user: CurrentUser, home: Home, parentId: string | null, list: NewPage[]) {
  if (parentId) {
    await lockRows(tx, user.workspaceId);
    home = await homeUnder(tx, parentId, home);
  }
  const tops = list.filter((p) => !p.parentId);
  const topKeys = generateNKeysBetween(await lastSiblingPosition(home, parentId), null, tops.length);
  const lastKey = new Map<string, string | null>();
  const now = new Date();
  const rows = list.map((p) => {
    let position: string;
    if (!p.parentId) position = topKeys[tops.indexOf(p)];
    else {
      position = generateKeyBetween(lastKey.get(p.parentId) ?? null, null);
      lastKey.set(p.parentId, position);
    }
    return {
      id: p.id,
      workspaceId: user.workspaceId,
      ...home,
      parentId: p.parentId ?? parentId,
      title: p.title.slice(0, 500),
      iconEmoji: p.iconEmoji,
      coverUrl: p.coverUrl,
      coverPosition: p.coverPosition,
      pageOptions: readPageOptions(p.options),
      position,
      createdBy: user.id,
      lastEditedBy: user.id,
      lastEditedAt: now,
    };
  });
  if (rows.length) await tx.insert(pages).values(rows);
  const docs = list.filter((p) => p.state?.length).map((p) => ({ pageId: p.id, state: p.state! }));
  if (docs.length) await tx.insert(pageDocs).values(docs);
  return list[0]?.id;
}

/*
 * "Move to…" and Import. Up to MOVE_TARGETS.all pages the picker gets them all and searches them itself; past that it
 * gets the recently changed ones and asks for a search (findMoveTargets). The same pages either way: ones I can open,
 * in my teamspaces or My pages, under pages that are all such pages too.
 */
export const MOVE_TARGETS = { all: 1000, found: 50 };

type Target = { id: string; parentId: string | null; teamspaceId: string | null; title: string; iconEmoji: string | null };
type TargetRow = { id: string; parent_id: string | null; teamspace_id: string | null; title: string; icon_emoji: string | null; owner_id: string | null; access_restricted: boolean };
const targetCols = sql`p.id, p.parent_id, p.teamspace_id, p.title, p.icon_emoji, p.owner_id, p.access_restricted`;
const targetWhere = (user: CurrentUser, tsIds: string[]) => sql`p.deleted_at is null and p.kind = 'page' and p.workspace_id = ${user.workspaceId}
  and (p.teamspace_id in (select unnest(${sql.raw(`'{${tsIds.join(",")}}'::uuid[]`)})) or (p.teamspace_id is null and p.owner_id = ${user.id}))
  and not exists (select 1 from pages db where db.id = p.parent_id and db.kind = 'database')`;
const openTargets = async (user: CurrentUser, rows: TargetRow[]) => {
  // Judged from the rows just read; only ancestors outside the list are read again (pageLevels).
  const levels = await pageLevels(user, rows.map((p) => ({ id: p.id, parentId: p.parent_id, teamspaceId: p.teamspace_id, ownerId: p.owner_id, kind: "page", accessRestricted: p.access_restricted })));
  return rows.filter((p) => levels.get(p.id));
};

/** Recently changed first: the pages whose title holds `q` (all of them for ""), each with the titles above it. */
async function searchTargets(user: CurrentUser, tsIds: string[], q: string, exclude?: string, homes?: (string | null)[]) {
  const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const inHomes = homes ? sql`and coalesce(p.teamspace_id::text, '') in (select jsonb_array_elements_text(${JSON.stringify(homes.map((h) => h ?? ""))}::jsonb))` : sql``;
  const found: { id: string; teamspaceId: string | null; title: string; iconEmoji: string | null; path: string[] }[] = [];
  const known = new Map<string, TargetRow & { fits: boolean }>();
  const batch = MOVE_TARGETS.found * 4;
  for (let at = 0; found.length < MOVE_TARGETS.found; at += batch) {
    const rows = [...(await db.execute<TargetRow>(sql`
      select ${targetCols} from pages p where ${targetWhere(user, tsIds)} ${q ? sql`and p.title ilike ${like}` : sql``} ${inHomes}
      order by greatest(p.updated_at, p.last_edited_at) desc, p.id limit ${batch} offset ${at}`))];
    // The ways up, then one judgement over all of them.
    const above = [...new Set(rows.flatMap((p) => (p.parent_id && !known.has(p.parent_id) ? [p.parent_id] : [])))];
    const ups = above.length
      ? [...(await db.execute<TargetRow & { fits: boolean }>(sql`
          with recursive up as (
            select id, parent_id from pages where id in (select jsonb_array_elements_text(${JSON.stringify(above)}::jsonb)::uuid)
            union select p.id, p.parent_id from pages p join up on p.id = up.parent_id
          ) select ${targetCols}, coalesce((${targetWhere(user, tsIds)}), false) as fits from up join pages p on p.id = up.id`))]
      : [];
    const open = new Set((await openTargets(user, [...rows, ...ups])).map((p) => p.id));
    for (const p of ups) known.set(p.id, { ...p, fits: p.fits && open.has(p.id) });
    for (const p of rows) {
      if (found.length >= MOVE_TARGETS.found) break;
      if (!open.has(p.id) || p.id === exclude) continue;
      const path: string[] = [];
      let ok = true;
      for (let up = p.parent_id, hops = 0; up && ok && hops < 100; hops++) {
        const x = known.get(up);
        ok = Boolean(x?.fits) && up !== exclude; // a page can't move inside itself
        if (x) path.unshift(x.title);
        up = x?.parent_id ?? null;
      }
      if (ok) found.push({ id: p.id, teamspaceId: p.teamspace_id, title: p.title, iconEmoji: p.icon_emoji, path });
    }
    if (rows.length < batch) break;
  }
  return found;
}

/** The server's search of a long list, at most MOVE_TARGETS.found. */
export async function findMoveTargets(user: CurrentUser, q: string, exclude?: string, homes?: (string | null)[]) {
  if (isClient(user)) return [];
  return searchTargets(user, await myTeamspaceIds(user), q, exclude, homes);
}

/** Live teamspaces and pages I can move or import into (no tables, no rows). */
/** `recent` is there only for a long list, which is searched on the server instead. */
export async function moveTargets(user: CurrentUser): Promise<{ teamspaces: { id: string; name: string; iconEmoji: string | null; iconUrl: string | null }[]; pages: Target[]; recent?: Awaited<ReturnType<typeof searchTargets>> }> {
  if (isClient(user)) return { teamspaces: [], pages: [] }; // 7.6: a guest moves nothing
  const tsIds = await myTeamspaceIds(user);
  const [teamspaces, list] = await Promise.all([
    tsIds.length
      ? db.select({ id: schema.teamspaces.id, name: schema.teamspaces.name, iconEmoji: schema.teamspaces.iconEmoji, iconUrl: schema.teamspaces.iconUrl }).from(schema.teamspaces).where(inArray(schema.teamspaces.id, tsIds)).orderBy(asc(schema.teamspaces.name))
      : [],
    db.execute<TargetRow>(sql`select ${targetCols} from pages p where ${targetWhere(user, tsIds)} order by p.position collate "C" limit ${MOVE_TARGETS.all + 1}`),
  ]);
  if (list.length > MOVE_TARGETS.all) return { teamspaces, pages: [], recent: await searchTargets(user, tsIds, "") };
  // Titles only of pages they can open: a restricted page in their teamspace is not theirs to see.
  const open = await openTargets(user, [...list]);
  return { teamspaces, pages: open.map((p): Target => ({ id: p.id, parentId: p.parent_id, teamspaceId: p.teamspace_id, title: p.title, iconEmoji: p.icon_emoji })) };
}
export type MoveTargets = Awaited<ReturnType<typeof moveTargets>>;

export const touch = (user: CurrentUser) => ({ lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() });
