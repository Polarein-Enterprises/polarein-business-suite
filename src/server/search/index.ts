/*
 * 7.7 SN-1/SN-4: keeps search_documents (a derived, rebuildable copy) in step with pages, rows and files.
 * No server-only import: the collab process runs this through server/search-index.ts. Nothing here checks who may SEE a
 * document; that is the query's job (workspace-search.ts). Every statement is parameterised.
 * Staleness is a version string built in SQL (edit times, title, parent, teamspace, body time), so a sweep only rebuilds
 * what changed. ponytail: the version has a hash of the columns' visibility but none of cell values; a cell edit that doesn't touch last_edited_at waits for
 * reindexTable or Rebuild.
 */
import { READING_TYPES } from "../../lib/props/sources";
import { sql } from "drizzle-orm";
import { hiddenForAudience } from "../hidden-props";
import { db } from "../db";
import type { Prop } from "../../lib/props/types";
import { buildFileSearchDoc, buildPageSearchDoc, uuids, type SearchDoc } from "./doc-builder";

export const INDEXED_KINDS = ["page", "database", "dashboard"] as const;
const CHUNK = 100;

// The last term hashes the table's columns' hidden_from, type and config (formulas read other columns), so hiding a field by any path makes its rows stale.
// The leading number goes up when what counts as hidden changes, so every entry is built again (2: progress, SLA, history).
const VERSION = sql`concat_ws('|', 2, p.last_edited_at, p.updated_at, d.updated_at, p.title, p.parent_id, p.teamspace_id, p.kind,
  (select md5(coalesce(string_agg(dp.id::text || array_to_string(dp.hidden_from, ',') || dp.type || case when dp.type in (${sql.join(READING_TYPES.map((t) => sql`${t}`), sql`, `)}) then dp.config::text else '' end, ';' order by dp.id), ''))
   from database_props dp where dp.database_page_id = case when p.kind = 'database' then p.id else p.parent_id end))`;

/** True when the file (alias f) sits in a Files cell of a column hidden from any audience: its name then goes to the hidden half, like the cell text. */
const FILE_HIDDEN = sql`exists (select 1 from pages r join database_props dp on dp.database_page_id = r.parent_id and dp.type = 'files' and cardinality(dp.hidden_from) > 0
  where r.id = f.page_id and r.props -> dp.id::text @> jsonb_build_array(jsonb_build_object('url', '/api/files/' || f.id::text)))`;
const FILE_VERSION = sql`case when ${FILE_HIDDEN} then 'file|hidden' else 'file|open' end`;

/** Property ids hidden from ANY audience in a workspace (guest or member), columns that read them included. */
export async function hiddenFromAnyone(workspaceId: string): Promise<Set<string>> {
  const [g, m] = await Promise.all([hiddenForAudience("guest", workspaceId), hiddenForAudience("member", workspaceId)]);
  return new Set([...g, ...m]);
}

async function upsert(d: SearchDoc, version: string) {
  // A page that became a row (or the reverse) leaves no second copy behind.
  await db.execute(sql`delete from search_documents where entity_id = ${d.entityId} and entity_type <> ${d.entityType}`);
  await db.execute(sql`
    insert into search_documents (workspace_id, entity_type, entity_id, page_id, teamspace_id, table_id, title, title_norm, body_text, body_hidden_text, sections,
      tsv, tsv_hidden, source_updated_at, source_version, source_editor_id, indexed_at)
    values (${d.workspaceId}, ${d.entityType}, ${d.entityId}, ${d.pageId}, ${d.teamspaceId}, ${d.tableId}, ${d.title}, ${d.titleNorm}, ${d.bodyText}, ${d.bodyHiddenText},
      ${JSON.stringify(d.sections)}::jsonb, ${d.tsvTitle}::tsvector || ${d.tsvBody}::tsvector, ${d.tsvHidden}::tsvector,
      ${d.sourceUpdatedAt?.toISOString() ?? null}::timestamptz, ${version}, ${d.sourceEditorId}, now())
    on conflict (entity_type, entity_id) do update set
      workspace_id = excluded.workspace_id, page_id = excluded.page_id, teamspace_id = excluded.teamspace_id, table_id = excluded.table_id,
      title = excluded.title, title_norm = excluded.title_norm, body_text = excluded.body_text, body_hidden_text = excluded.body_hidden_text,
      sections = excluded.sections, tsv = excluded.tsv, tsv_hidden = excluded.tsv_hidden, source_updated_at = excluded.source_updated_at,
      source_version = excluded.source_version, source_editor_id = excluded.source_editor_id, indexed_at = now()`);
}

type PageRow = {
  id: string; workspace_id: string; teamspace_id: string | null; parent_id: string | null; kind: string; title: string;
  props: Record<string, unknown> | null; computed: Record<string, unknown> | null; last_edited_at: Date | string | null; last_edited_by: string | null;
  deleted_at: Date | null; parent_kind: string | null; state: Uint8Array | null; version: string;
};

/** (Re)builds the documents of these pages and rows; removes the document of one that is gone, trashed or not indexed. Returns the counts. */
export async function indexPages(ids: string[]): Promise<{ indexed: number; removed: number }> {
  let indexed = 0;
  let removed = 0;
  const hiddenByWs = new Map<string, Set<string>>();
  const tables = new Map<string, Prop[]>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const batch = ids.slice(i, i + CHUNK);
    const rows = [...(await db.execute<PageRow>(sql`
      select p.id, p.workspace_id, p.teamspace_id, p.parent_id, p.kind, p.title, p.props, p.computed, p.last_edited_at, p.last_edited_by, p.deleted_at,
        par.kind as parent_kind, d.state, ${VERSION} as version
      from pages p left join pages par on par.id = p.parent_id left join page_docs d on d.page_id = p.id
      where p.id = any(${uuids(batch)})`))];
    const seen = new Set(rows.map((r) => r.id));
    const gone = batch.filter((id) => !seen.has(id));
    for (const r of rows) {
      if (r.deleted_at || !(INDEXED_KINDS as readonly string[]).includes(r.kind)) gone.push(r.id);
    }
    if (gone.length) {
      await db.execute(sql`delete from search_documents where entity_type in ('page', 'row') and entity_id = any(${uuids(gone)})`);
      removed += gone.length;
    }
    for (const r of rows) {
      if (r.deleted_at || !(INDEXED_KINDS as readonly string[]).includes(r.kind)) continue;
      let hidden = hiddenByWs.get(r.workspace_id);
      if (!hidden) hiddenByWs.set(r.workspace_id, (hidden = await hiddenFromAnyone(r.workspace_id)));
      let table: Prop[] | null = null;
      if (r.parent_id && r.parent_kind === "database") {
        table = tables.get(r.parent_id) ?? null;
        if (!table) {
          const props = await db.execute<{ id: string; name: string; type: Prop["type"]; options: Prop["options"]; config: Prop["config"] }>(sql`
            select id, name, type, options, config from database_props where database_page_id = ${r.parent_id}`);
          tables.set(r.parent_id, (table = [...props].map((p) => ({ ...p, description: null }))));
        }
      }
      const doc = buildPageSearchDoc(
        { id: r.id, workspaceId: r.workspace_id, teamspaceId: r.teamspace_id, parentId: r.parent_id, kind: r.kind, title: r.title, props: r.props, computed: r.computed,
          lastEditedAt: r.last_edited_at ? new Date(r.last_edited_at) : null, lastEditedBy: r.last_edited_by, table, state: r.state ? new Uint8Array(r.state) : null },
        hidden,
      );
      await upsert(doc, r.version);
      indexed++;
    }
  }
  return { indexed, removed };
}

/** (Re)builds the documents of these files; removes one whose file is gone. */
export async function indexFiles(ids: string[]): Promise<{ indexed: number; removed: number }> {
  let indexed = 0;
  let removed = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const batch = ids.slice(i, i + CHUNK);
    const rows = [...(await db.execute<{ id: string; workspace_id: string; name: string; page_id: string | null; created_at: Date; created_by: string; teamspace_id: string | null; hidden: boolean }>(sql`
      select f.id, f.workspace_id, f.name, f.page_id, f.created_at, f.created_by, p.teamspace_id, ${FILE_HIDDEN} as hidden
      from files f left join pages p on p.id = f.page_id where f.id = any(${uuids(batch)})`))];
    const seen = new Set(rows.map((r) => r.id));
    const gone = batch.filter((id) => !seen.has(id));
    if (gone.length) {
      await db.execute(sql`delete from search_documents where entity_type = 'file' and entity_id = any(${uuids(gone)})`);
      removed += gone.length;
    }
    for (const r of rows) {
      await upsert(buildFileSearchDoc({ id: r.id, workspaceId: r.workspace_id, name: r.name, pageId: r.page_id, teamspaceId: r.teamspace_id, createdAt: new Date(r.created_at), createdBy: r.created_by, hidden: r.hidden }), r.hidden ? "file|hidden" : "file|open");
      indexed++;
    }
  }
  return { indexed, removed };
}

/** One entity. A page and a row are both "page" or "row": the page's own state decides which it is. */
export const indexEntity = (type: "page" | "row" | "file", id: string) => (type === "file" ? indexFiles([id]) : indexPages([id]));

/** A table's own document and every row's (after a hidden-field or column change). */
export async function reindexTable(tableId: string): Promise<{ indexed: number; removed: number }> {
  const rows = await db.execute<{ id: string }>(sql`select id from pages where parent_id = ${tableId} and deleted_at is null`);
  const ids = [tableId, ...[...rows].map((r) => r.id)];
  const out = await indexPages(ids);
  const files = [...(await db.execute<{ id: string }>(sql`select id from files where page_id = any(${uuids(ids)})`))].map((r) => r.id);
  for (let i = 0; i < files.length; i += CHUNK) await indexFiles(files.slice(i, i + CHUNK)); // a Files column's names follow its visibility
  return out;
}

export type StaleOpts = { workspaceId?: string; force?: boolean; since?: Date; quietSeconds?: number };

/** Live pages whose document is missing or out of date. `since` limits it to pages touched after that time; `quietSeconds` waits for edits to stop (the debounce). */
export async function stalePageIds(o: StaleOpts = {}): Promise<string[]> {
  // With `since`, start from the pages touched after it (two indexes) instead of reading every page every few seconds.
  const since = o.since?.toISOString();
  const touched = since
    ? sql`(select id as touched_id from pages where greatest(updated_at, last_edited_at) >= ${since}::timestamptz
        union select page_id from page_docs where updated_at >= ${since}::timestamptz) t join pages p on p.id = t.touched_id`
    : sql`pages p`;
  const rows = await db.execute<{ id: string }>(sql`
    select p.id from ${touched} left join page_docs d on d.page_id = p.id
    left join search_documents s on s.entity_id = p.id and s.entity_type in ('page', 'row')
    where p.deleted_at is null and p.kind in ('page', 'database', 'dashboard')
      and (${o.workspaceId ?? null}::uuid is null or p.workspace_id = ${o.workspaceId ?? null}::uuid)
      and (${o.force === true} or s.id is null or s.source_version is distinct from ${VERSION})
      and (${o.quietSeconds ?? 0} = 0 or greatest(p.updated_at, p.last_edited_at, d.updated_at) <= now() - make_interval(secs => ${o.quietSeconds ?? 0}))
    limit 5000`);
  return [...rows].map((r) => r.id);
}

/** Files with no document yet, or whose Files column has since been hidden (or shown). */
export async function unindexedFileIds(workspaceId?: string): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    select f.id from files f left join search_documents s on s.entity_type = 'file' and s.entity_id = f.id
    where (s.id is null or s.source_version is distinct from ${FILE_VERSION}) and (${workspaceId ?? null}::uuid is null or f.workspace_id = ${workspaceId ?? null}::uuid) limit 5000`);
  return [...rows].map((r) => r.id);
}

/** Documents whose page is trashed, deleted or no longer indexed, and whose file is gone. Returns how many went. */
export async function removeOrphans(workspaceId?: string): Promise<number> {
  const rows = await db.execute<{ id: string }>(sql`
    delete from search_documents s
    where (${workspaceId ?? null}::uuid is null or s.workspace_id = ${workspaceId ?? null}::uuid)
      and ((s.entity_type in ('page', 'row') and not exists (select 1 from pages p where p.id = s.entity_id and p.deleted_at is null and p.kind in ('page', 'database', 'dashboard')))
        or (s.entity_type = 'file' and not exists (select 1 from files f where f.id = s.entity_id)))
    returning s.id`);
  return [...rows].length;
}

/** Brings one workspace fully up to date. `force` rebuilds every document. Progress is reported after each chunk. */
export async function sweepWorkspace(workspaceId: string, o: { force?: boolean; onProgress?: (done: number, total: number) => void | Promise<void> } = {}) {
  const pageIds = await stalePageIdsAll(workspaceId, o.force === true);
  const fileIds = o.force ? await allFileIds(workspaceId) : await unindexedFileIds(workspaceId);
  const total = pageIds.length + fileIds.length;
  await o.onProgress?.(0, total);
  let done = 0;
  for (let i = 0; i < pageIds.length; i += CHUNK) {
    const c = pageIds.slice(i, i + CHUNK);
    await indexPages(c);
    done += c.length;
    await o.onProgress?.(done, total);
  }
  for (let i = 0; i < fileIds.length; i += CHUNK) {
    const c = fileIds.slice(i, i + CHUNK);
    await indexFiles(c);
    done += c.length;
    await o.onProgress?.(done, total);
  }
  const removed = await removeOrphans(workspaceId);
  return { total, removed };
}

async function stalePageIdsAll(workspaceId: string, force: boolean) {
  // ponytail: a normal sweep takes at most 5000 stale pages; the next loop pass or sweep takes the rest.
  if (!force) return stalePageIds({ workspaceId });
  const rows = await db.execute<{ id: string }>(sql`select id from pages where workspace_id = ${workspaceId} and deleted_at is null and kind in ('page', 'database', 'dashboard')`);
  return [...rows].map((r) => r.id);
}

async function allFileIds(workspaceId: string) {
  const rows = await db.execute<{ id: string }>(sql`select id from files where workspace_id = ${workspaceId}`);
  return [...rows].map((r) => r.id);
}

export async function workspaceIdsWithPages(): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`select id from workspaces`);
  return [...rows].map((r) => r.id);
}
