/*
 * R34-6, one time and safe to repeat: copies made before the app gave a copy its own file rows. It only adds rows
 * (same bytes, on the copy's page), and only with proof that the app made the copy from a page that holds the file:
 *  1. the body block is the very same Yjs item as the holder's (a copy by the app keeps item ids; a link pasted by
 *     hand is a new item, so it never counts);
 *  2. the audit log says one page was copied from the other (Make a copy), for its cells and cover;
 *  3. a duplicated table row, "<title> (copy)" beside its original with the same cell, neither shared nor restricted
 *     (so everyone who can open the copy can open the original anyway).
 * Anything else is left as it is and counted.
 * The added row keeps the bytes with the copy. It does not change the copy's link, which still names the original's row,
 * and nothing but that row and its page decides who opens it (requireFile).
 */
import { sql } from "drizzle-orm";
import * as Y from "yjs";
import { db, schema } from "./db";
import { dropFiles, linkedFiles, stillLinked } from "./file-rows";

type File = typeof schema.files.$inferSelect;

/**
 * Rows of pages deleted for good before R34-6 (or never attached): no page, a month old, linked from nowhere.
 * Counted only, unless `remove`: then they and the bytes no other row uses are deleted, for good.
 */
export async function fileLeftovers(workspaceId: string, { remove = false } = {}) {
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ id: string; size: number }>(sql`
      select id, size from files where workspace_id = ${workspaceId} and page_id is null and created_at < now() - interval '30 days'`);
    const linked = rows.length ? await stillLinked(tx, workspaceId, [...rows].map((r) => r.id)) : new Set<string>();
    const left = [...rows].filter((r) => !linked.has(r.id));
    if (remove) await dropFiles(tx, workspaceId, left.map((r) => r.id));
    return { files: left.length, bytes: left.reduce((n, r) => n + Number(r.size), 0) };
  });
}

/** "client:clock:file" for each block of a body that shows an uploaded file. */
function shownBlocks(state: Uint8Array) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const out: [string, string][] = [];
    for (const node of doc.getXmlFragment("document-store").createTreeWalker(() => true)) {
      if (!(node instanceof Y.XmlElement) || !node._item) continue;
      const { client, clock } = node._item.id;
      for (const id of linkedFiles(Object.values(node.getAttributes()).filter((v) => typeof v === "string"))) out.push([`${client}:${clock}:${id}`, id]);
    }
    return out;
  } finally {
    doc.destroy();
  }
}

export async function repairCopiedFiles(workspaceId: string, { dryRun = false } = {}) {
  const { files } = schema;
  const all = await db.select().from(files).where(sql`${files.workspaceId} = ${workspaceId} and ${files.storageKey} is not null`);
  const byId = new Map(all.map((f) => [f.id, f]));
  const holds = new Set(all.filter((f) => f.pageId).map((f) => `${f.storageKey} ${f.pageId}`));
  const add: (Omit<File, "id" | "createdAt"> & { pageId: string })[] = [];
  const give = (f: File, pageId: string) => {
    if (holds.has(`${f.storageKey} ${pageId}`)) return false;
    holds.add(`${f.storageKey} ${pageId}`);
    const { id: _id, createdAt: _at, ...rest } = f;
    add.push({ ...rest, pageId });
    return true;
  };

  // 1. Bodies (current and saved versions), one page at a time.
  const blocks = new Map<string, { file: string; pages: Set<string> }>();
  const linkedBy = new Map<string, Set<string>>(); // page -> files its content links today
  const note = (page: string, ids: string[]) => ids.forEach((id) => (linkedBy.get(page) ?? linkedBy.set(page, new Set()).get(page)!).add(id));
  for (const [table, current] of [["page_docs", true], ["page_versions", false]] as const) {
    const keys = await db.execute<{ id: string; page_id: string }>(sql`
      select ${sql.raw(current ? "d.page_id as id" : "d.id")}, d.page_id from ${sql.raw(table)} d join pages p on p.id = d.page_id
      where p.workspace_id = ${workspaceId} and position('/files/'::bytea in d.state) > 0`);
    for (const k of [...keys]) {
      const [row] = await db.execute<{ state: Buffer }>(sql`select state from ${sql.raw(table)} where ${sql.raw(current ? "page_id" : "id")} = ${k.id}`);
      if (!row) continue;
      for (const [block, file] of shownBlocks(new Uint8Array(row.state))) {
        const hit = blocks.get(block) ?? blocks.set(block, { file, pages: new Set() }).get(block)!;
        hit.pages.add(k.page_id);
        if (current) note(k.page_id, [file]);
      }
    }
  }
  for (const { file, pages } of blocks.values()) {
    const f = byId.get(file);
    if (f?.pageId && pages.has(f.pageId)) for (const p of pages) if (linkedBy.get(p)?.has(file)) give(f, p);
  }

  // 2 and 3. Cells and covers.
  const cells = await db.execute<{ id: string; props: string; cover_url: string | null }>(sql`
    select id, coalesce(props::text, '') || ' ' || coalesce(computed::text, '') as props, cover_url from pages
    where workspace_id = ${workspaceId} and (props::text like '%/files/%' or computed::text like '%/files/%' or cover_url like '%/files/%')`);
  for (const c of [...cells]) note(c.id, linkedFiles(c.props, c.cover_url));
  const copies = await db.execute<{ source: string; copy: string }>(sql`
    select page_id as source, detail ->> 'copy' as copy from audit_log
    where workspace_id = ${workspaceId} and action = 'page.copy' and page_id is not null order by created_at`);
  const duplicates = await db.execute<{ source: string; copy: string }>(sql`
    select q.id as source, p.id as copy from pages p
    join pages t on t.id = p.parent_id and t.kind = 'database'
    join pages q on q.parent_id = p.parent_id and q.id <> p.id and p.title = coalesce(nullif(q.title, ''), 'Untitled') || ' (copy)'
    where p.workspace_id = ${workspaceId} and p.props::text like '%/files/%' and not p.access_restricted and not q.access_restricted
      and not exists (select 1 from page_shares s where s.page_id in (p.id, q.id))
      and not exists (select 1 from share_links l where l.page_id in (p.id, q.id))`);
  const pairs = [...copies].map((r) => ({ ...r, both: false })).concat([...duplicates].map((r) => ({ ...r, both: true })));
  // Until nothing new: a copy of a copy is served by the row the first pass gave the copy.
  for (let added = true; added; ) {
    added = false;
    for (const { source, copy, both } of pairs)
      for (const id of linkedBy.get(copy) ?? []) {
        const f = byId.get(id);
        if (f && holds.has(`${f.storageKey} ${source}`) && (!both || linkedBy.get(source)?.has(id)) && give(f, copy)) added = true;
      }
  }

  // Links to another page's file that nothing proves: left alone.
  let unproved = 0;
  for (const [page, ids] of linkedBy) for (const id of ids) if (byId.has(id) && !holds.has(`${byId.get(id)!.storageKey} ${page}`)) unproved++;
  // Only for pages that still exist (the audit log outlives them).
  const live = new Set([...(await db.execute<{ id: string }>(sql`select id from pages where workspace_id = ${workspaceId}`))].map((r) => r.id));
  const rows = add.filter((r) => live.has(r.pageId));
  if (!dryRun) for (let i = 0; i < rows.length; i += 500) await db.insert(files).values(rows.slice(i, i + 500));
  return { added: rows.length, unproved };
}
