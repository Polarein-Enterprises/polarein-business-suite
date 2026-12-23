"use server";

/*
 * 4B Synced blocks: each synced block stores its Yjs document on a hidden page (kind = 'synced').
 * Multiple pages mount a nested Editor pointing at the same synced page id, so edits appear live
 * across every instance. "Synced" pages inherit access from the host page where they were created
 * (parentId = hostPageId) and are excluded from sidebars, search, page counts and subpage lists.
 */
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db";
import { AppError, pageAccess, pageLevels, requirePage } from "./pages";
import { touch } from "./page-data";
import { getCurrentUser } from "./session";
import { homeUnder } from "./page-tree";
import { lockRows } from "./table-engine";

const { pages } = schema;
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();

/** Creates a hidden synced-block page inheriting access from `hostPageId`. */
export async function createSyncedBlock(hostPageId: string, label?: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const host = await requirePage(user, uuid.parse(hostPageId), "edit");
    if (host.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash first.");
    const title = z.string().trim().max(120).optional().parse(label) || "Synced block";
    const [row] = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      const home = await homeUnder(tx, host.id, host);
      return tx
      .insert(pages)
      .values({
        workspaceId: host.workspaceId,
        teamspaceId: home.teamspaceId,
        ownerId: home.teamspaceId ? null : home.ownerId, // M1: a personal page's synced block belongs to the page's owner, not the clicker
        parentId: host.id,
        kind: "synced",
        title,
        position: "a0",
        createdBy: user.id,
        ...touch(user),
      })
      .returning({ id: pages.id, title: pages.title });
    });
    return { id: row.id, title: row.title, userName: user.name };
  });
}

/** Checks my access level on a synced block page before mounting its nested editor. */
export async function getSyncedInfo(syncedPageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await pageAccess(user, uuid.parse(syncedPageId));
    if (!a?.level || a.page.deletedAt || a.page.kind !== "synced") {
      throw new AppError("FORBIDDEN", "No access");
    }
    return { id: a.page.id, title: a.page.title, level: a.level, userName: user.name, locked: !!a.page.pageOptions?.locked };
  });
}

/**
 * Live synced blocks I can open, for "Link existing", newest first. L6: only `kind = 'synced'` pages and their
 * ancestors are loaded (pageLevels needs the chain for inherited access), never every page in the workspace.
 */
export async function listSyncedBlocks(query = "") {
  return run(async () => {
    const user = await getCurrentUser();
    const q = z.string().max(100).parse(query).trim();
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    type Row = { id: string; parent_id: string | null; teamspace_id: string | null; owner_id: string | null; kind: string; access_restricted: boolean; title: string; last_edited_at: string | Date | null; hit: boolean };
    const rows = [
      ...(await db.execute<Row>(sql`
        with recursive hits as (
          select id from pages
          where workspace_id = ${user.workspaceId} and kind = 'synced' and deleted_at is null and title ilike ${pattern}
          order by last_edited_at desc nulls last limit 40
        ), up as (
          select id, parent_id, teamspace_id, owner_id, kind, access_restricted, title, last_edited_at, true as hit from pages where id in (select id from hits)
          union
          select p.id, p.parent_id, p.teamspace_id, p.owner_id, p.kind, p.access_restricted, p.title, p.last_edited_at, false from pages p join up on p.id = up.parent_id
        ) select * from up`)),
    ];
    const levels = await pageLevels(
      user,
      rows.map((r) => ({ id: r.id, parentId: r.parent_id, teamspaceId: r.teamspace_id, ownerId: r.owner_id, kind: r.kind, accessRestricted: r.access_restricted })),
    );
    const seen = new Set<string>();
    return rows
      .filter((r) => r.hit && levels.get(r.id) && !seen.has(r.id) && seen.add(r.id))
      .sort((a, b) => new Date(b.last_edited_at ?? 0).getTime() - new Date(a.last_edited_at ?? 0).getTime())
      .slice(0, 20)
      .map((r) => ({ id: r.id, title: r.title || "Synced block" }));
  });
}
