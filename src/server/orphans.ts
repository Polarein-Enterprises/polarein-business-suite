import "server-only";
/*
 * M2/M3 garbage collection of what page blocks leave behind: linked/inline views (database_views hosted on a page),
 * hidden inline tables and hidden synced pages whose block was deleted. Safe by construction:
 * - only after GRACE without changes (undo, an offline browser or a slow collab save can bring the block back);
 * - only when no page body, template, saved component, dashboard or home layout mentions the id. Yjs stores block
 *   props as whole UTF-8 strings, so a byte search of page_docs (and of template bodies, stored as base64 Yjs) finds every live reference; a false hit only keeps
 *   something longer;
 * - inline tables go to Trash (as normal tables, so a restore shows them in the sidebar), never deleted;
 *   synced pages and views hold no rows and are deleted, synced pages only when they have no subpages.
 * ponytail: page_versions isn't searched (scanning every snapshot each hour is too heavy), so restoring a version older
 * than GRACE may show "This linked view no longer exists". Search recent versions too if that bites.
 */
import { filesOfDeleted } from "./file-rows";
import { sql } from "drizzle-orm";
import { db } from "./db";

const GRACE = sql.raw(`interval '7 days'`);
const BATCH = 50;

/** SQL: true when the text id `idText` is mentioned nowhere a block or widget could point at it from. */
const unreferenced = (idText: ReturnType<typeof sql>) => sql`
  not exists (select 1 from page_docs d where position(convert_to(${idText}, 'UTF8') in d.state) > 0)
  and not exists (select 1 from page_templates t where strpos(t.content::text, ${idText}) > 0)
  and not exists (select 1 from page_templates t, jsonb_array_elements(t.content) e
    where e->>'state' is not null and position(convert_to(${idText}, 'UTF8') in decode(e->>'state', 'base64')) > 0)
  and not exists (select 1 from saved_components c where strpos(c.blocks::text, ${idText}) > 0)
  and not exists (select 1 from pages q where q.kind = 'dashboard' and strpos(coalesce(q.props::text, ''), ${idText}) > 0)
  and not exists (select 1 from users u where strpos(coalesce(u.settings::text, ''), ${idText}) > 0)
  and not exists (select 1 from workspaces w where strpos(coalesce(w.settings::text, ''), ${idText}) > 0)`;

/** One sweep of a workspace. Returns what it removed, for logs and tests. */
export async function sweepOrphans(workspaceId: string, conn: Pick<typeof db, "transaction"> = db) {
  return conn.transaction(async (tx) => {
    const views = await tx.execute<{ id: string }>(sql`
      delete from database_views v where v.id in (
        select v2.id from database_views v2 join pages h on h.id = v2.host_page_id
        where h.workspace_id = ${workspaceId} and v2.host_block_id is not null and v2.updated_at < now() - ${GRACE}
          and ${unreferenced(sql`v2.id::text`)}
        limit ${BATCH}
      ) returning v.id`);
    // Inline tables: no block mentions them, no view hosted on a page shows them, no relation reads them.
    const tables = await tx.execute<{ id: string }>(sql`
      select p.id from pages p
      where p.workspace_id = ${workspaceId} and p.kind = 'database' and p.deleted_at is null and coalesce(p.props->>'inline', '') = 'true'
        and greatest(p.updated_at, coalesce(p.last_edited_at, p.updated_at)) < now() - ${GRACE}
        and not exists (select 1 from database_views v where v.database_page_id = p.id and v.host_page_id is not null)
        and not exists (select 1 from database_props r where r.config->'relation'->>'databaseId' = p.id::text)
        and ${unreferenced(sql`p.id::text`)}
      limit ${BATCH}`);
    for (const t of tables)
      await tx.execute(sql`
        with recursive sub as (select id from pages where id = ${t.id} union select p.id from pages p join sub on p.parent_id = sub.id where p.deleted_at is null)
        update pages set deleted_at = now(), trash_root_id = ${t.id}, props = case when id = ${t.id} then props - 'inline' else props end
        where id in (select id from sub)`);
    const doomed = await tx.execute<{ id: string }>(sql`
        select p.id from pages p left join page_docs d on d.page_id = p.id
        where p.workspace_id = ${workspaceId} and p.kind = 'synced' and p.deleted_at is null
          and greatest(p.updated_at, coalesce(p.last_edited_at, p.updated_at), coalesce(d.updated_at, p.updated_at)) < now() - ${GRACE}
          and not exists (select 1 from pages c where c.parent_id = p.id)
          and ${unreferenced(sql`p.id::text`)}
        limit ${BATCH}`);
    const ids = [...doomed].map((r) => r.id);
    const dropFiles = await filesOfDeleted(tx, workspaceId, ids);
    const synced = ids.length ? await tx.execute<{ id: string }>(sql`delete from pages where id = any(${`{${ids.join(",")}}`}::uuid[]) returning id`) : [];
    await dropFiles();
    return { views: [...views].map((r) => r.id), tables: [...tables].map((r) => r.id), synced: [...synced].map((r) => r.id) };
  });
}

const lastSweep = new Map<string, number>();
/** At most one sweep per workspace per hour per server process; run it from `after()` so no request waits. */
export async function maybeSweepOrphans(workspaceId: string) {
  const now = Date.now();
  if (now - (lastSweep.get(workspaceId) ?? 0) < 3_600_000) return;
  lastSweep.set(workspaceId, now);
  try {
    await sweepOrphans(workspaceId);
  } catch (e) {
    console.error("orphan sweep failed", e);
  }
}
