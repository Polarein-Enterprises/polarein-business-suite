/*
 * R34-6: an uploaded file's row belongs to one page, and several rows may share its bytes (storage_key).
 * A copy the app makes gets rows of its own; deleting a page for good removes its rows, and the bytes only when
 * nothing uses them. When in doubt the row and the bytes stay, and a log line says so. Drive files are never touched.
 * Also used by the collab process: no "server-only".
 */
import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { and, inArray, sql } from "drizzle-orm";
import * as Y from "yjs";
import { afterCommit, db, schema } from "./db";
import { uploadDir } from "./upload-paths";

type Conn = Pick<typeof db, "select" | "insert" | "delete" | "execute">;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** A stored link to an uploaded file, as the app writes it (also the public page's "/s/<token>/f/<id>"). */
export const FILE_LINK = new RegExp(`(?:/api/files|/f)/(${UUID})`, "gi");
const uuids = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;
const texts = (list: string[]) => sql`${`{${list.map((s) => `"${s}"`).join(",")}}`}::text[]`;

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
  const rows = await tx.select().from(files).where(and(sql`${files.workspaceId} = ${workspaceId}`, inArray(files.id, ids)));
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

/** Of these file ids, the ones something that still exists links to. */
export async function stillLinked(tx: Conn, workspaceId: string, ids: string[]) {
  const pattern = `(?:/api/files|/f)/(${UUID})`;
  const hit = await tx.execute<{ id: string }>(sql`
    with x as (
      select unnest(regexp_matches(t, ${pattern}, 'gi')) as id from (
        select props::text || ' ' || coalesce(computed::text, '') as t from pages where workspace_id = ${workspaceId}
        union all select cover_url from pages where workspace_id = ${workspaceId} and cover_url is not null
        union all select encode(d.state, 'escape') from page_docs d join pages p on p.id = d.page_id where p.workspace_id = ${workspaceId} and position('/files/'::bytea in d.state) + position('/f/'::bytea in d.state) > 0
        union all select encode(v.state, 'escape') from page_versions v join pages p on p.id = v.page_id where p.workspace_id = ${workspaceId} and position('/files/'::bytea in v.state) + position('/f/'::bytea in v.state) > 0
        union all select coalesce(icon_url, '') || ' ' || coalesce(cover_url, '') from teamspaces where workspace_id = ${workspaceId}
        union all select settings::text from users where workspace_id = ${workspaceId}
        union all select settings::text from workspaces where id = ${workspaceId}
        union all select definition::text from db_templates where workspace_id = ${workspaceId}
        union all select t.defaults::text from row_templates t join pages p on p.id = t.database_page_id where p.workspace_id = ${workspaceId}
        union all select content::text from page_templates where workspace_id = ${workspaceId}
        union all select to_jsonb(f)::text from database_forms f join pages p on p.id = f.database_page_id where p.workspace_id = ${workspaceId}
        union all select w.spec::text from database_views w join pages p on p.id = w.database_page_id where p.workspace_id = ${workspaceId}
      ) s where t is not null)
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
 * Removes these file rows unless something still links to them, then the bytes no row uses (after the commit).
 * A linked one keeps its row, without a page if its page is gone.
 */
export async function dropFiles(tx: Conn, workspaceId: string, ids: string[]) {
  if (!ids.length) return;
  const linked = await stillLinked(tx, workspaceId, ids);
  if (linked.size) console.warn(`[files] kept ${linked.size} file(s) of deleted pages that something still links to: ${[...linked].slice(0, 20).join(" ")}`);
  const gone = ids.filter((id) => !linked.has(id));
  if (!gone.length) return;
  const rows = await tx.delete(schema.files).where(inArray(schema.files.id, gone)).returning({ storageKey: schema.files.storageKey });
  const keys = [...new Set(rows.flatMap((r) => (r.storageKey ? [r.storageKey] : [])))];
  if (!keys.length) return;
  await afterCommit(async () => {
    // Asked again after the commit: another row (a copy) may hold the same bytes.
    const used = new Set((await db.select({ k: schema.files.storageKey }).from(schema.files).where(inArray(schema.files.storageKey, keys))).map((r) => r.k));
    await Promise.all(
      keys.filter((k) => !used.has(k)).map((k) => unlink(path.join(uploadDir(), k)).catch((e) => e?.code !== "ENOENT" && console.warn("[files] bytes not removed:", k, e?.message))),
    );
  });
}

/**
 * For the places that delete pages for good: call with the pages about to be deleted (their subpages are found here)
 * before the delete, and run what comes back after it, in the same transaction.
 */
export async function filesOfDeleted(tx: Conn, workspaceId: string, rootIds: string[]) {
  if (!rootIds.length) return async () => {};
  const rows = await tx.execute<{ id: string }>(sql`
    with recursive sub as (select id from pages where id = any(${uuids(rootIds)})
      union select p.id from pages p join sub on p.parent_id = sub.id)
    select f.id from files f where f.page_id in (select id from sub)`);
  const ids = [...rows].map((r) => r.id);
  return () => dropFiles(tx, workspaceId, ids);
}
