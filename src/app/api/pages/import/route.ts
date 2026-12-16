/*
 * POST /api/pages/import: multipart with `file` (.md, or a .zip of .md and .csv files: PBS's own export or Notion's)
 * and optional `parentId` / `teamspaceId` (neither: My pages). Pages land at the end of that place, with
 * the zip's folders as subpages; each .csv in the zip becomes a table there. Returns { id, count, tables } (the
 * first page made, else the first table).
 * ponytail: tables go next to the imported pages, not under the page whose folder held the .csv; a Notion
 * "Name_all.csv" twin of "Name.csv" is skipped.
 */
import { z } from "zod";
import { MAX_UPLOAD_BYTES } from "@/lib/files";
import { filesToTree } from "@/lib/md-tree";
import { instantiatePages } from "@/lib/page-templates";
import { readZip } from "@/lib/zip";
import { markdownToState } from "@/server/blocknote";
import { db } from "@/server/db";
import { importIntoNewTables, previewSheets } from "@/server/import-actions";
import { insertPages, resolveHome, type NewPage } from "@/server/page-data";
import { AppError } from "@/server/pages";
import { getCurrentUser } from "@/server/session";
import { parseSpreadsheetBuffer } from "@/server/spreadsheet";
import { MAX_IMPORT_SHEETS } from "@/lib/import-types";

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
    const csvs = entries.filter((e) => /\.csv$/i.test(e.name) && !e.name.split("/").some((p) => p.startsWith(".") || p === "__MACOSX") && !(/_all\.csv$/i.test(e.name) && entries.some((o) => o.name === e.name.replace(/_all\.csv$/i, ".csv")))).slice(0, MAX_IMPORT_SHEETS);
    if (!tree.length && !csvs.length) return fail(400, "There are no .md or .csv files in this .zip.");
    if (tree.length > MAX_PAGES) return fail(400, `Import up to ${MAX_PAGES} pages at a time.`);
    const list: NewPage[] = [];
    for (const p of tree) list.push({ id: p.id, parentId: p.parentId, title: p.title, iconEmoji: null, coverUrl: null, coverPosition: 50, options: {}, state: await markdownToState(p.markdown) });
    const pageId = list.length ? await db.transaction((tx) => insertPages(tx, user, home, target.data.parentId, list)) : null;
    const sheets = (await Promise.all(csvs.map((e) => parseSpreadsheetBuffer(e.name.split("/").pop()!, e.data).catch(() => [])))).flat();
    let tableId: string | null = null;
    if (sheets.length) {
      const config = { dateOrder: "dmy", sheets: previewSheets(sheets, "dmy").map((p, index) => ({ index, name: p.name, columns: p.columns.map((c) => ({ header: c.header, type: c.type })) })) };
      tableId = (await importIntoNewTables(user, home, target.data.parentId, sheets, config)).databaseId;
    }
    return Response.json({ id: pageId ?? tableId, count: list.length, tables: sheets.length, skipped: [] }, { status: 201 });
  } catch (e) {
    if (e instanceof AppError) return fail(e.code === "NOT_FOUND" ? 404 : 400, e.message);
    throw e;
  }
}
