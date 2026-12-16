/*
 * POST /api/pages/import: multipart with `file` (.md or .zip of .md files, as our export makes)
 * and optional `parentId` / `teamspaceId` (neither: My pages). Pages land at the end of that place, with
 * the zip's folders as subpages. Returns { id, count, skipped } (the first page made; tables left out).
 */
import { z } from "zod";
import { MAX_UPLOAD_BYTES } from "@/lib/files";
import { filesToTree } from "@/lib/md-tree";
import { instantiatePages } from "@/lib/page-templates";
import { readZip } from "@/lib/zip";
import { markdownToState } from "@/server/blocknote";
import { db } from "@/server/db";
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
  try {
    const user = await getCurrentUser();
    const home = await resolveHome(user, target.data);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isZip = /\.zip$/i.test(file.name) || (bytes[0] === 0x50 && bytes[1] === 0x4b);
    let entries: { name: string; data: Uint8Array }[];
    if (isZip) {
      try {
        entries = readZip(bytes);
      } catch (e) {
        return fail(400, (e as Error).message);
      }
    } else if (/\.(md|markdown|txt)$/i.test(file.name)) entries = [{ name: file.name.replace(/\.txt$/i, ".md"), data: bytes }];
    else return fail(400, "Import a .md file, or a .zip of .md files.");

    const tree = instantiatePages(filesToTree(entries.map((e) => ({ name: e.name, text: text(e.data) }))));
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
