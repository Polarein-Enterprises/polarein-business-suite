/*
 * The one guard for re-parenting a page: it must run inside the transaction that writes parent_id. Two moves at once (A under B,
 * B under A) would each pass a check made before writing and leave a loop, so movers of one organisation take turns.
 */
import { eq, sql } from "drizzle-orm";
import { AppError } from "./app-error";
import { schema, type db } from "./db";
import { lockRows } from "./table-engine";

const { pages } = schema;
export type Home = { teamspaceId: string | null; ownerId: string | null };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** True when putting the page under `parentId` would close a loop; the caller refuses the move. */
export async function lockAndFindLoop(tx: Tx, workspaceId: string, pageId: string, parentId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`page-tree:${workspaceId}`}, 0))`);
  // `union`, not `union all`: it also ends on a loop that is already in the data.
  const up = await tx.execute<{ id: string }>(sql`
    with recursive up as (
      select id, parent_id from pages where id = ${parentId}
      union select p.id, p.parent_id from pages p join up on p.id = up.parent_id
    ) select id from up where id = ${pageId}`);
  return [...up].length > 0;
}

/**
 * The home a new child of `parentId` takes, read after lockRows (moves and Trash take it too, so it can't change before
 * commit). Refuses a parent in Trash. `checked`: the home the person's rights were checked against; if the parent has moved
 * since, they try again and are checked against the new one.
 */
export async function homeUnder(tx: Tx | typeof db, parentId: string, checked?: Home): Promise<Home> {
  const [p] = await tx.select({ teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, parentId));
  if (!p || p.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
  if (checked && (p.teamspaceId !== checked.teamspaceId || (!p.teamspaceId && p.ownerId !== checked.ownerId))) throw new AppError("CONFLICT", "That page just moved. Try again.");
  return { teamspaceId: p.teamspaceId, ownerId: p.ownerId };
}

/**
 * Moves a page under `parentId` (null: the top of `home`): tree lock, then row lock, both pages read again, and the whole
 * subtree takes the new home. Returns the parent it left.
 */
export async function reparent(tx: Tx, o: { workspaceId: string; pageId: string; parentId: string | null; home: Home; set?: Partial<typeof pages.$inferInsert> }) {
  if (o.parentId && (await lockAndFindLoop(tx, o.workspaceId, o.pageId, o.parentId))) throw new AppError("VALIDATION", "A page can't move inside itself.");
  await lockRows(tx, o.workspaceId);
  const [page] = await tx.select({ parentId: pages.parentId, deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, o.pageId));
  if (!page || page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash to move it.");
  const home = o.parentId ? await homeUnder(tx, o.parentId, o.home) : o.home;
  await tx.update(pages).set({ ...o.set, parentId: o.parentId }).where(eq(pages.id, o.pageId));
  // updated_at moves only where the home did: the search index picks changes up by it.
  await tx.execute(sql`
    with recursive sub as (select id from pages where id = ${o.pageId} union select p.id from pages p join sub on p.parent_id = sub.id)
    update pages set teamspace_id = ${home.teamspaceId}, owner_id = ${home.ownerId}, updated_at = now()
    where id in (select id from sub) and (teamspace_id is distinct from ${home.teamspaceId}::uuid or owner_id is distinct from ${home.ownerId}::uuid)`);
  return { from: page.parentId };
}

/**
 * A page that stays where it is but changes teamspace or owner: its subpages go with it. A meeting under it keeps its own.
 * Call before the transaction's first write. Returns how many pages the tree holds.
 */
export async function rehome(tx: Tx, o: { workspaceId: string; pageId: string; home: Partial<Home> }) {
  await lockRows(tx, o.workspaceId);
  await tx.update(pages).set({ ...o.home, updatedAt: new Date() }).where(eq(pages.id, o.pageId));
  const [{ n }] = await tx.execute<{ n: number }>(sql`
    with recursive sub as (select id from pages where id = ${o.pageId} union select p.id from pages p join sub on p.parent_id = sub.id where p.kind <> 'meeting'),
    moved as (update pages c set teamspace_id = r.teamspace_id, owner_id = r.owner_id, updated_at = now() from pages r
      where r.id = ${o.pageId} and c.id in (select id from sub) and (c.teamspace_id is distinct from r.teamspace_id or c.owner_id is distinct from r.owner_id))
    select count(*)::int as n from sub`);
  return n;
}
