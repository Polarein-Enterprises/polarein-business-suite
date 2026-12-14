/*
 * POST /api/pages/import: multipart with `file` (.md or .zip of .md files, as our export or Notion's makes)
 * and optional `parentId` / `teamspaceId` (neither: My pages). Pages land at the end of that place, with
 * the zip's folders as subpages. Returns { id, count, skipped } (the first page made; tables left out).
 * 5B, Notion exports (src/lib/notion-import.ts planNotionImport): images and files the pages show go through
 * the uploads pipeline (saveFile), links between pages point at the new pages, tables become a page with their
 * rows. Tables that look like personal data are left out unless `include` (JSON array of table keys, exactly the
 * ones to import) names them. `preview=1` only reads the zip: { notion, pages, tables } and writes nothing.
 */
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { cleanName, MAX_UPLOAD_BYTES, resolveMime } from "@/lib/files";
import { filesToTree } from "@/lib/md-tree";
import { FILE_TOKEN, isNotionExport, PAGE_TOKEN, planNotionImport, type ZipFile } from "@/lib/notion-import";
import { instantiatePages } from "@/lib/page-templates";
import { readZip } from "@/lib/zip";
import { markdownToState } from "@/server/blocknote";
import { db, schema } from "@/server/db";
import { saveFile } from "@/server/files";
import { normalizeImage } from "@/server/heic";
import { insertPages, resolveHome, type NewPage } from "@/server/page-data";
import { AppError } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

const fail = (status: number, error: string) => Response.json({ error }, { status });
const MAX_PAGES = 500;
const text = (d: Uint8Array) => new TextDecoder().decode(d);

export async function POST(request: Request) {
  if (Number(request.headers.get("content-length")) > MAX_UPLOAD_BYTES + 64 * 1024) return fail(413, `Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || !file.size) return fail(400, "Choose a .md or .zip file to import.");
  if (file.size > MAX_UPLOAD_BYTES) return fail(413, `Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  const target = z.object({ parentId: z.uuid().nullable(), teamspaceId: z.uuid().nullable() }).safeParse({ parentId: form!.get("parentId") || null, teamspaceId: form!.get("teamspaceId") || null });
  if (!target.success) return fail(400, "That destination isn't valid.");
  let include: string[] | null = null;
  try {
    const raw = form!.get("include");
    include = typeof raw === "string" && raw ? z.array(z.string().max(2000)).max(1000).parse(JSON.parse(raw)) : null;
  } catch {
    return fail(400, "That list of tables isn't valid.");
  }
  const preview = form!.get("preview") === "1";
  try {
    const user = await getCurrentUser();
    const home = await resolveHome(user, target.data);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isZip = /\.zip$/i.test(file.name) || (bytes[0] === 0x50 && bytes[1] === 0x4b);
    let entries: ZipFile[];
    if (isZip) {
      try {
        entries = readZip(bytes);
        // Notion splits big exports into Part-1.zip, Part-2.zip … inside the download.
        entries = entries.flatMap((e) => (/\.zip$/i.test(e.name) ? readZip(e.data) : [e]));
      } catch (e) {
        return fail(400, (e as Error).message);
      }
    } else if (/\.(md|markdown|txt)$/i.test(file.name)) entries = [{ name: file.name.replace(/\.txt$/i, ".md"), data: bytes }];
    else return fail(400, "Import a .md file, or a .zip of .md files.");

    if (isNotionExport(entries)) {
      const plan = planNotionImport(entries, include);
      if (preview) return Response.json({ notion: true, pages: plan.pages.length, tables: plan.tables });
      if (!plan.pages.length) return fail(400, "Nothing left to import: every page was in a table you left out.");
      if (plan.pages.length > MAX_PAGES) return fail(400, `Import up to ${MAX_PAGES} pages at a time.`);
      const tree = instantiatePages(plan.pages);
      const pageId = new Map(tree.map((p) => [p.ref, p.id]));
      // Files first, with no page (saveFile checks a page exists); each is moved onto its page below.
      const byName = new Map(entries.map((e) => [e.name.replace(/\\/g, "/").replace(/^\/+/, ""), e.data]));
      const fileUrl: string[] = [];
      const fileOwner = new Map<string, string>();
      for (const [i, path] of plan.files.entries()) {
        const data = byName.get(path)!;
        const up = await normalizeImage({ bytes: data, name: cleanName(path), mime: resolveMime(data, "") }).catch(() => null);
        if (!up) continue;
        const row = await saveFile(user, { ...up, pageId: null });
        fileUrl[i] = `/api/files/${row.id}`;
        const owner = tree.find((p) => p.markdown.includes(`${FILE_TOKEN}${i}/`));
        if (owner) fileOwner.set(row.id, owner.id);
      }
      const swap = (md: string) =>
        md.replace(new RegExp(`(${PAGE_TOKEN}|${FILE_TOKEN})(\\d+)/`, "g"), (_, kind: string, n: string) => (kind === PAGE_TOKEN ? `/p/${pageId.get(Number(n))}` : (fileUrl[Number(n)] ?? "")));
      const list: NewPage[] = [];
      for (const p of tree) list.push({ id: p.id, parentId: p.parentId, title: p.title, iconEmoji: p.icon, coverUrl: null, coverPosition: 50, options: {}, state: await markdownToState(swap(p.markdown)) });
      const id = await db.transaction(async (tx) => {
        const first = await insertPages(tx, user, home, target.data.parentId, list);
        for (const pid of new Set(fileOwner.values())) {
          const ids = [...fileOwner].filter(([, owner]) => owner === pid).map(([fid]) => fid);
          await tx.update(schema.files).set({ pageId: pid }).where(inArray(schema.files.id, ids));
        }
        return first;
      });
      return Response.json({ id, count: list.length, skipped: plan.skipped }, { status: 201 });
    }

    const tree = instantiatePages(filesToTree(entries.map((e) => ({ name: e.name, text: text(e.data) }))));
    if (preview) return Response.json({ notion: false, pages: tree.length, tables: [] });
    if (!tree.length) return fail(400, "There are no .md files in this .zip.");
    if (tree.length > MAX_PAGES) return fail(400, `Import up to ${MAX_PAGES} pages at a time.`);
    const list: NewPage[] = [];
    for (const p of tree) list.push({ id: p.id, parentId: p.parentId, title: p.title, iconEmoji: null, coverUrl: null, coverPosition: 50, options: {}, state: await markdownToState(p.markdown) });
    const id = await db.transaction((tx) => insertPages(tx, user, home, target.data.parentId, list));
    return Response.json({ id, count: list.length, skipped: [] }, { status: 201 });
  } catch (e) {
    if (e instanceof AppError) return fail(e.code === "NOT_FOUND" ? 404 : 400, e.message);
    throw e;
  }
}
