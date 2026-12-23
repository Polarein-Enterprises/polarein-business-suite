/*
 * 7.8 GP-12: empties the Trash of pages that have been in it longer than the organisation chose (workspace.trashDays:
 * 7, 30, 90 or 365; 0 = Never, the default). One page goes the way "Delete forever" does (deletePageForever in
 * src/server/actions.ts): rollups recompute, then subpages and bodies cascade.
 * Grace: changing the period records workspace.trashFrom, TRASH_GRACE_DAYS ahead, and nothing is removed before it.
 * A period with no trashFrom removes nothing. Meetings keep their own purge (PBS_TRASH_DAYS).
 * ponytail: at most BATCH Trash entries per organisation per hour; a big backlog drains over a few runs.
 * Runs in the collab process (phase 18a starts it): no "server-only" imports.
 */
import { keepHiddenUnder } from "../src/server/hidden-props";
import { sql } from "drizzle-orm";
import { readGeneralSettings } from "../src/lib/general-settings";
import { db, schema } from "../src/server/db";
import { lockRows, rowsChanged } from "../src/server/table-engine";
import { filesOfDeleted, sweepRemovedFiles } from "../src/server/file-rows";
import { withWorkspace } from "../src/server/db/tenant";

export const TRASH_GRACE_DAYS = 7;
const BATCH = 200;
const DAY = 86_400_000;

/** One organisation. The settings are read under a row lock, so a switch back to Never that saved first wins. */
function purgeWorkspace(workspaceId: string, now: Date) {
  return db.transaction(async (tx) => {
    await lockRows(tx, workspaceId);
    const [ws] = await tx.execute<{ settings: Record<string, unknown> | null }>(sql`select settings from workspaces where id = ${workspaceId} and deleted_at is null for update`);
    const days = readGeneralSettings(ws?.settings)["workspace.trashDays"];
    const from = Date.parse(String(ws?.settings?.["workspace.trashFrom"] ?? ""));
    if (!days || !(from <= now.getTime())) return 0;
    const cutoff = new Date(now.getTime() - days * DAY).toISOString();
    // Trash entries past the period with nothing under them that is live or was trashed since. A synced block's page is
    // never an entry of its own (the orphan sweep handles it).
    const roots = await tx.execute<{ id: string }>(sql`
      select r.id from pages r
      where r.workspace_id = ${workspaceId} and r.trash_root_id = r.id and r.kind <> 'synced' and r.deleted_at < ${cutoff}
        and not exists (
          with recursive sub as (
            select id, deleted_at from pages where parent_id = r.id
            union select p.id, p.deleted_at from pages p join sub on p.parent_id = sub.id)
          select 1 from sub where deleted_at is null or deleted_at >= ${cutoff})
      order by r.deleted_at limit ${BATCH}
      for update of r`);
    let pages = 0;
    for (const root of roots) {
      const gone = await tx.execute<{ id: string }>(sql`
        with recursive sub as (select id from pages where id = ${root.id} union select p.id from pages p join sub on p.parent_id = sub.id) select id from sub`);
      if (!gone.length) continue; // already cascaded away with an earlier entry
      await rowsChanged(tx, [...gone].map((r) => r.id));
      const dropFiles = await filesOfDeleted(tx, workspaceId, [root.id]);
      await keepHiddenUnder(tx, workspaceId, root.id); // 7.6 AC-25
      await tx.execute(sql`delete from pages where id = ${root.id}`);
      await dropFiles();
      pages += gone.length;
    }
    if (pages) await tx.insert(schema.auditLog).values({ workspaceId, actorId: null, action: "workspace.trash_purged", detail: { pages, days } });
    return pages;
  });
}

/** Every organisation with a period set (or only `only`). Returns pages removed per organisation. */
export async function purgeTrash(now = new Date(), only?: string[]): Promise<Record<string, number>> {
  const rows = await db.execute<{ id: string }>(sql`select id from workspaces where deleted_at is null and coalesce(settings ->> 'workspace.trashDays', '0') <> '0'`);
  const out: Record<string, number> = {};
  for (const { id } of rows) {
    if (only && !only.includes(id)) continue;
    try {
      const n = await withWorkspace(id, () => purgeWorkspace(id, now));
      if (n) out[id] = n;
    } catch (e) {
      console.error("[trash-retention]", id, e instanceof Error ? e.message : e);
    }
  }
  return out;
}

/** Removed files' bytes, once nothing has used them for 7 days (src/server/file-rows.ts): now, then daily. */
function startFileSweep() {
  const tick = () => void sweepRemovedFiles().catch((e) => console.error("[files] sweep", e instanceof Error ? e.message : e));
  tick();
  setInterval(tick, DAY).unref();
}

/** Runs now and then every hour. */
export function startTrashRetention(every = 3_600_000) {
  const tick = () => void purgeTrash().catch((e) => console.error("[trash-retention]", e instanceof Error ? e.message : e));
  tick();
  startFileSweep();
  return setInterval(tick, every).unref();
}
