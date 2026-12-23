/*
 * R34-6: an uploaded file's row belongs to one page, and several rows may share its bytes (storage_key).
 * A copy the app makes gets rows of its own. Deleting a page for good removes its rows at once; the bytes stay
 * REMOVED_DAYS (table removed_files) and go only if nothing uses them then (sweepRemovedFiles). Only a table version
 * that creates the file's own row again gives it back. A row something still links to stays, for those who could open its page. Drive files
 * are never touched.
 * Also used by the collab process: no "server-only".
 */
import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import * as Y from "yjs";
import { afterCommit, crossOrg, db, schema } from "./db";
import { asSystem, withWorkspace } from "./db/tenant";
import { accessNow } from "./access-sql";
import { SEARCHED } from "./file-places";
import { uploadDir } from "./upload-paths";

type Conn = Pick<typeof db, "select" | "insert" | "delete" | "execute">;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** A stored link to an uploaded file, as the app writes it (also the public page's "/s/<token>/f/<id>"). */
export const FILE_LINK = new RegExp(`(?:/api/files|/f)/(${UUID})`, "gi");
const uuids = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;
const texts = (list: string[]) => sql`${`{${list.map((s) => `"${s}"`).join(",")}}`}::text[]`;

/** How long the bytes of a removed file stay. */
export const REMOVED_DAYS = 7;

/** File ids linked from a text, a JSON value or a page body's Yjs state (its strings are stored as plain UTF-8). */
export function linkedFiles(...values: unknown[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (!v) continue;
    const text = v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : typeof v === "string" ? v : JSON.stringify(v);
    for (const m of text.matchAll(FILE_LINK)) out.add(m[1].toLowerCase());
  }
  return [...out];
}

/* Copies ------------------------------------------------------------------ */

/**
 * Rows of their own for the files a copy shows. `wanted` is the file ids the copied content links, `from` maps each
 * source page to its copy. A file gets a new row only if a source page holds it, so a link pasted in from elsewhere
 * stays what it was and gives nobody access. `named` are files a template listed when it was saved (they were held
 * then); they are copied to the page given even if their row has no page any more.
 * Returns old id to new id, for the content, and `add` to run once the new pages are in.
 */
export async function copyFileRows(tx: Conn, userId: string, workspaceId: string, wanted: string[], from: Map<string, string>, named = new Map<string, string>()) {
  const map = new Map<string, string>();
  const ids = [...new Set([...(from.size ? wanted : []), ...named.keys()])];
  if (!ids.length) return { map, add: async () => {} };
  const { files } = schema;
  // Held until the copy commits: a move to Drive finishing meanwhile waits, then sees the new rows and keeps the bytes (FL-3).
  const rows = await tx.select().from(files).where(and(sql`${files.workspaceId} = ${workspaceId}`, inArray(files.id, ids))).for("share");
  const copies = rows.flatMap((f) => {
    const pageId = named.get(f.id) ?? (f.pageId ? from.get(f.pageId) : undefined);
    if (!pageId) return [];
    const id = randomUUID();
    map.set(f.id, id);
    return [{ ...f, id, pageId, createdBy: userId, createdAt: undefined }];
  });
  return {
    map,
    add: async () => {
      if (copies.length) await tx.insert(files).values(copies);
    },
  };
}

/** Points the links in a JSON value (cells, computed values, a cover address) at the copies' rows. */
export function relinkValue<T>(value: T, map: Map<string, string>): T {
  if (!map.size || value === null || value === undefined) return value;
  const swap = (s: string) => s.replace(FILE_LINK, (all, id: string) => (map.has(id.toLowerCase()) ? all.slice(0, -id.length) + map.get(id.toLowerCase())! : all));
  return (typeof value === "string" ? swap(value) : JSON.parse(swap(JSON.stringify(value)))) as T;
}

/** The same in a page body: block attributes, links in text, and comment threads. Unchanged state comes back as is. */
export function relinkDoc(state: Uint8Array, map: Map<string, string>): Uint8Array {
  if (!linkedFiles(state).some((id) => map.has(id))) return state;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    doc.transact(() => {
      for (const node of doc.getXmlFragment("document-store").createTreeWalker(() => true)) {
        if (node instanceof Y.XmlElement) {
          for (const [k, v] of Object.entries(node.getAttributes())) if (typeof v === "string" && relinkValue(v, map) !== v) node.setAttribute(k, relinkValue(v, map));
        } else if (node instanceof Y.XmlText) {
          let at = 0;
          for (const op of node.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
            const len = typeof op.insert === "string" ? op.insert.length : 1;
            const next = op.attributes && relinkValue(op.attributes, map);
            if (next && JSON.stringify(next) !== JSON.stringify(op.attributes)) {
              // Written again, not re-formatted: a changed format can leave the old address in the body's bytes.
              if (typeof op.insert === "string") (node.delete(at, len), node.insert(at, op.insert, next));
              else node.format(at, len, next);
            }
            at += len;
          }
        }
      }
      const walk = (m: Y.Map<unknown> | Y.Array<unknown>) => {
        const entries: [string | number, unknown][] = m instanceof Y.Map ? [...m.entries()] : m.toArray().map((v, i) => [i, v]);
        for (const [k, v] of entries) {
          if (v instanceof Y.Map || v instanceof Y.Array) walk(v);
          else if (v && !(v instanceof Y.AbstractType) && !(v instanceof Uint8Array) && m instanceof Y.Map) {
            const next = relinkValue(v, map);
            if (JSON.stringify(next) !== JSON.stringify(v)) m.set(k as string, next);
          }
        }
      };
      walk(doc.getMap("threads"));
    });
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/* Deleting for good ------------------------------------------------------- */

/** The text of every place a link can be (src/server/file-places.ts), one row per column that holds "/files/" or "/f/". */
function places(workspaceId: string, except: string[] = []): SQL {
  // `except`: pages about to be deleted, so that their own content does not count.
  const own: Record<string, string> = { pages: "id", page_docs: "page_id", page_versions: "page_id" };
  const arms = Object.entries(SEARCHED).flatMap(([table, p]) =>
    p.cols.map((col) => {
      const c = sql.raw(`x."${col}"`);
      const [text, has] =
        col === "state"
          ? [sql`encode(${c}, 'escape')`, sql`position('/files/'::bytea in ${c}) + position('/f/'::bytea in ${c}) > 0`]
          : [sql`${c}::text`, sql`${c}::text ~* '/(files|f)/'`];
      const skip = except.length && own[table] ? sql` and x.${sql.raw(own[table])} <> all(${uuids(except)})` : sql``;
      return sql`select ${text} as t from ${sql.raw(`"${table}"`)} x where ${p.where(workspaceId)} and ${has}${skip}`;
    }),
  );
  return sql.join(arms, sql` union all `);
}

/** Of these file ids, the ones something that still exists links to. */
export async function stillLinked(tx: Conn, workspaceId: string, ids: string[], except: string[] = []) {
  const pattern = `(?:/api/files|/f)/(${UUID})`;
  const hit = await tx.execute<{ id: string }>(sql`
    with x as (select unnest(regexp_matches(t, ${pattern}, 'gi')) as id from (${places(workspaceId, except)}) s)
    select distinct lower(id) as id from x where lower(id) = any(${texts(ids)})
    union select f.file_id::text from proof_versions f where f.file_id = any(${uuids(ids)})
    union select m.file_id::text from file_moves m where m.file_id = any(${uuids(ids)}) and m.status in ('queued', 'running')`);
  const out = new Set([...hit].map((r) => r.id));
  // Page templates keep their bodies as base64, and list the files their pages held.
  const templates = await tx.execute<{ content: { state?: string | null; coverUrl?: string | null; files?: string[] }[] }>(sql`select content from page_templates where workspace_id = ${workspaceId}`);
  const wanted = new Set(ids);
  for (const t of templates)
    for (const p of t.content)
      for (const id of [...(p.files ?? []), ...linkedFiles(p.coverUrl, p.state ? Buffer.from(p.state, "base64") : null)]) if (wanted.has(id)) out.add(id);
  return out;
}

/**
 * Removes these file rows unless something still links to them. No bytes are touched: each file is noted in
 * removed_files, with the page it was on, and sweepRemovedFiles decides about its bytes REMOVED_DAYS later.
 * `pageOf` names the pages of rows whose page is already deleted. A linked row is kept, without a page if its page is gone,
 * and then only `viewers` open it (who could open its page when it was deleted).
 */
export async function dropFiles(tx: Conn, workspaceId: string, ids: string[], pageOf = new Map<string, string>(), viewers = new Map<string, string[]>()) {
  if (!ids.length) return;
  const linked = await stillLinked(tx, workspaceId, ids);
  if (linked.size) console.warn(`[files] kept ${linked.size} file(s) of deleted pages that something still links to: ${[...linked].slice(0, 20).join(" ")}`);
  const note = ids.filter((id) => !linked.has(id) || pageOf.has(id));
  if (note.length) {
    const pairs = note.map((id) => sql`(${id}::uuid, ${pageOf.get(id) ?? null}::uuid, ${`{${(viewers.get(id) ?? []).join(",")}}`}::uuid[])`);
    await tx.execute(sql`
      insert into removed_files (file_id, workspace_id, page_id, viewers, name, mime, size, storage, storage_key, drive_file_id, drive_link_id, created_by, file_created_at)
      select f.id, f.workspace_id, coalesce(v.page_id, f.page_id), v.viewers, f.name, f.mime, f.size, f.storage, f.storage_key, f.drive_file_id, f.drive_link_id, f.created_by, f.created_at
      from files f join (values ${sql.join(pairs, sql`, `)}) v (id, page_id, viewers) on v.id = f.id
      where f.workspace_id = ${workspaceId}
      on conflict (file_id) do update set removed_at = now(), page_id = coalesce(excluded.page_id, removed_files.page_id),
        viewers = case when excluded.page_id is null then removed_files.viewers else excluded.viewers end`);
  }
  const gone = ids.filter((id) => !linked.has(id));
  if (gone.length) await tx.delete(schema.files).where(inArray(schema.files.id, gone));
}

/**
 * Who can open the pages of the files that something outside the deleted pages links to (a saved component, a button, a
 * workflow, a teamspace link, another page): asked before the delete, while the pages are there. Clients are never among
 * them: they can't open a page in Trash.
 */
async function viewersOf(tx: Conn, workspaceId: string, pageOf: Map<string, string>, pageIds: string[]) {
  const out = new Map<string, string[]>();
  if (!pageOf.size) return out;
  const gone = await tx.execute<{ id: string }>(sql`
    with recursive sub as (select id from pages where id = any(${uuids(pageIds)})
      union select p.id from pages p join sub on p.parent_id = sub.id) select id from sub`);
  const used = await stillLinked(tx, workspaceId, [...pageOf.keys()], [...gone].map((r) => r.id));
  if (!used.size) return out;
  const people = await tx.execute<{ id: string }>(sql`select id from users where workspace_id = ${workspaceId} and active and removed_at is null and role <> 'guest'`);
  // A share or link with an end date must not turn into lasting access (R38-6): look as things will be once they all end,
  // then put them back. The savepoint also covers the meeting rules, which read the same dates.
  await tx.execute(sql`savepoint lasting`);
  const chain = sql`(with recursive up as (select id, parent_id from pages where id = any(${uuids(pageIds)})
    union select p.id, p.parent_id from pages p join up on p.id = up.parent_id) select id from up)`;
  await tx.execute(sql`update meeting_share_scopes set expires_at = now() - interval '1 second' where expires_at is not null and share_id in (select id from page_shares where page_id in ${chain})`);
  await tx.execute(sql`update page_shares set expires_at = now() - interval '1 second' where expires_at is not null and page_id in ${chain}`);
  await tx.execute(sql`update share_links set expires_at = now() - interval '1 second' where expires_at is not null and page_id in ${chain}`);
  const perPage = new Map<string, string[]>();
  for (const id of used) {
    const page = pageOf.get(id)!;
    let list = perPage.get(page);
    if (!list) {
      list = [];
      // db.$client is the transaction's own connection here.
      for (const u of people) if ((await accessNow(db.$client, u.id, page)).level !== null) list.push(u.id);
      perPage.set(page, list);
    }
    out.set(id, list);
  }
  await tx.execute(sql`rollback to savepoint lasting`);
  await tx.execute(sql`release savepoint lasting`);
  return out;
}

/**
 * For the places that delete pages for good: call with the pages about to be deleted (their subpages are found here)
 * before the delete, and run what comes back after it, in the same transaction.
 */
export async function filesOfDeleted(tx: Conn, workspaceId: string, rootIds: string[]) {
  if (!rootIds.length) return async () => {};
  const rows = await tx.execute<{ id: string; page_id: string }>(sql`
    with recursive sub as (select id from pages where id = any(${uuids(rootIds)})
      union select p.id from pages p join sub on p.parent_id = sub.id)
    select f.id, f.page_id from files f where f.page_id in (select id from sub)`);
  const pageOf = new Map([...rows].map((r) => [r.id, r.page_id]));
  const viewers = await viewersOf(tx, workspaceId, pageOf, [...new Set([...pageOf.values()])]);
  return () => dropFiles(tx, workspaceId, [...pageOf.keys()], pageOf, viewers);
}

/* The 7 days -------------------------------------------------------------- */

/** Whether any organisation's row, or a removed file still waiting, has these bytes (FL-6). */
export async function keyInUse(key: string) {
  const hit = await crossOrg(db, (q) => q.execute(sql`
    select 1 from files where storage_key = ${key} union all select 1 from removed_files where storage_key = ${key} limit 1`));
  return hit.length > 0;
}

type Removed = typeof schema.removedFiles.$inferSelect;
/** The row again, on its page: a new one, or the one that was kept without a page. The note of its removal goes. */
async function giveBack(tx: Conn, e: Removed) {
  await tx.execute(sql`
    insert into files (id, workspace_id, page_id, name, mime, size, storage, storage_key, drive_file_id, drive_link_id, created_by, created_at)
    select file_id, workspace_id, page_id, name, mime, size, storage, storage_key, drive_file_id,
      (select l.id from drive_file_links l where l.id = removed_files.drive_link_id), created_by, file_created_at
    from removed_files where file_id = ${e.fileId}
    on conflict (id) do update set page_id = excluded.page_id where files.page_id is null`);
  await tx.delete(schema.removedFiles).where(eq(schema.removedFiles.fileId, e.fileId));
}

/** What was noted when this file's row was removed or lost its page. */
export async function removalOf(workspaceId: string, id: string) {
  const r = schema.removedFiles;
  return (await db.select().from(r).where(and(eq(r.fileId, id), eq(r.workspaceId, workspaceId))))[0];
}

/**
 * The one way a removed file comes back: a table version creates its row again (restoreSnapshot, same transaction), and
 * the restored cells show it. Never on reading it, and never later: a link pasted afterwards gives nothing.
 */
export async function giveBackToRows(tx: Conn, workspaceId: string, rows: { id: string; props: unknown }[]) {
  const shown = new Map(rows.map((r) => [r.id, new Set(linkedFiles(r.props))]));
  if (!shown.size) return;
  const r = schema.removedFiles;
  const notes = await tx.select().from(r).where(and(eq(r.workspaceId, workspaceId), inArray(r.pageId, [...shown.keys()]))).for("update");
  for (const e of notes) if (shown.get(e.pageId!)!.has(e.fileId)) await giveBack(tx, e);
}

async function sweepWorkspace(workspaceId: string, before: Date) {
  const { removedFiles: r, files } = schema;
  await db.transaction(async (tx) => {
    const due = await tx.select().from(r).where(and(eq(r.workspaceId, workspaceId), sql`${r.removedAt} < ${before.toISOString()}`)).for("update", { skipLocked: true });
    if (!due.length) return;
    const ids = due.map((e) => e.fileId);
    const rows = new Map((await tx.select({ id: files.id, pageId: files.pageId }).from(files).where(inArray(files.id, ids))).map((f) => [f.id, f.pageId]));
    const missing = ids.filter((id) => !rows.has(id));
    const linked = missing.length ? await stillLinked(tx, workspaceId, missing) : new Set<string>();
    const gone: Removed[] = [];
    for (const e of due) {
      if (rows.get(e.fileId)) await tx.delete(r).where(eq(r.fileId, e.fileId)); // it has a page again
      else if (!rows.has(e.fileId) && !linked.has(e.fileId)) {
        await tx.delete(r).where(eq(r.fileId, e.fileId));
        gone.push(e);
      }
      // Otherwise it stays noted: kept without a page, or a link elsewhere holds the bytes (which gives no right to them).
    }
    await afterCommit(async () => {
      for (const e of gone) {
        if (!e.storageKey || (await keyInUse(e.storageKey))) continue; // a Drive file has no bytes here; Drive is not touched
        await unlink(path.join(uploadDir(), e.storageKey)).then(
          () => console.log(`[files] removed the bytes of ${e.fileId} (${e.storageKey}, ${e.size} bytes), deleted ${e.removedAt.toISOString()}`),
          (err) => err?.code !== "ENOENT" && console.warn("[files] bytes not removed:", e.storageKey, err?.message),
        );
      }
    });
  });
}

/** The daily sweep: for files removed more than REMOVED_DAYS ago, in every organisation (or only `only`). */
export async function sweepRemovedFiles(now = new Date(), only?: string[]) {
  const before = new Date(now.getTime() - REMOVED_DAYS * 86_400_000);
  const rows = await asSystem(async () => [...(await db.execute<{ id: string }>(sql`select distinct workspace_id as id from removed_files where removed_at < ${before.toISOString()}`))]);
  for (const { id } of rows) {
    if (only && !only.includes(id)) continue;
    await withWorkspace(id, () => sweepWorkspace(id, before)).catch((e) => console.error("[files] sweep", id, e instanceof Error ? e.message : e));
  }
}
