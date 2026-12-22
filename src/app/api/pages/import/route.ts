/*
 * POST /api/pages/import: multipart with `file` (.md, or a .zip of .md and .csv files: PBS's own export or Notion's)
 * and optional `parentId` / `teamspaceId` (neither: My pages). Pages land at the end of that place, with
 * the zip's folders as subpages; each .csv in the zip becomes a table there. Returns { id, count, tables } (the
 * first page made, else the first table).
 * ponytail: tables go next to the imported pages, not under the page whose folder held the .csv; a Notion
 * "Name_all.csv" twin of "Name.csv" is skipped.
 */
import { z } from "zod";
import { cappedForm, isTooLarge } from "@/lib/capped-body";
import { markdownZipRefusal } from "@/lib/md-limits";
import { filesToTree } from "@/lib/md-tree";
import { instantiatePages } from "@/lib/page-templates";
import { readZip } from "@/lib/zip";
import { importMarkdownPages } from "@/server/blocknote";
import { db } from "@/server/db";
import { uploadLimit } from "@/server/general/upload-limit";
import { ParseBusy } from "@/server/parse-worker";
import { importIntoNewTables, previewSheets } from "@/server/import-actions";
import { insertPages, resolveHome, type NewPage } from "@/server/page-data";
import { AppError } from "@/server/pages";
import { assertSameOrigin } from "@/server/assert-origin";
import { getCurrentUser } from "@/server/session";
import { parseSpreadsheetBuffer, SpreadsheetBusy, SpreadsheetError, type ParsedSheet } from "@/server/spreadsheet";
import { MAX_IMPORT_SHEETS } from "@/lib/import-types";

const fail = (status: number, error: string) => Response.json({ error }, { status });
const MAX_PAGES = 500;
const MAX_ZIP_RATIO = 100; // unpacked size over zip size: text compresses well, a zip bomb far more
const text = (d: Uint8Array) => new TextDecoder().decode(d);

export async function POST(request: Request) {
  const crossSite = assertSameOrigin(request);
  if (crossSite) return crossSite;
  const user = await getCurrentUser(); // signed in before any body is read
  const limit = await uploadLimit(user.workspaceId);
  const TOO_BIG = `Files can be up to ${limit.mb} MB.`;
  const MAX_BODY = limit.bytes + 64 * 1024; // the file plus the form fields
  if (Number(request.headers.get("content-length")) > MAX_BODY) return fail(413, TOO_BIG);
  let form: FormData | null = null;
  try {
    form = await cappedForm(request, MAX_BODY);
  } catch (e) {
    if (isTooLarge(e)) return fail(413, TOO_BIG);
  }
  const file = form?.get("file");
  if (!(file instanceof File) || !file.size) return fail(400, "Choose a .md or .zip file to import.");
  if (file.size > limit.bytes) return fail(413, TOO_BIG);
  const target = z.object({ parentId: z.uuid().nullable(), teamspaceId: z.uuid().nullable() }).safeParse({ parentId: form!.get("parentId") || null, teamspaceId: form!.get("teamspaceId") || null });
  if (!target.success) return fail(400, "That destination isn't valid.");
  try {
    const home = await resolveHome(user, target.data);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isZip = /\.zip$/i.test(file.name) || (bytes[0] === 0x50 && bytes[1] === 0x4b);
    let entries: { name: string; data: Uint8Array }[];
    if (isZip) {
      try {
        entries = readZip(bytes, { maxRatio: MAX_ZIP_RATIO });
      } catch (e) {
        return fail(400, (e as Error).message);
      }
    } else if (/\.(md|markdown|txt)$/i.test(file.name)) entries = [{ name: file.name.replace(/\.txt$/i, ".md"), data: bytes }];
    else return fail(400, "Import a .md file, or a .zip of .md files.");

    const tree = instantiatePages(filesToTree(entries.map((e) => ({ name: e.name, text: text(e.data) }))));
    const csvs = entries.filter((e) => /\.csv$/i.test(e.name) && !e.name.split("/").some((p) => p.startsWith(".") || p === "__MACOSX") && !(/_all\.csv$/i.test(e.name) && entries.some((o) => o.name === e.name.replace(/_all\.csv$/i, ".csv"))));
    if (!tree.length && !csvs.length) return fail(400, "There are no .md or .csv files in this .zip.");
    if (tree.length > MAX_PAGES) return fail(400, `Import up to ${MAX_PAGES} pages at a time.`);
    // Before any parsing: nothing is imported from a file over a limit (src/lib/md-limits.ts).
    const refused = markdownZipRefusal(tree);
    if (refused) return fail(400, refused);
    const tooMany = `Import up to ${MAX_IMPORT_SHEETS} tables at a time.`;
    if (csvs.length > MAX_IMPORT_SHEETS) return fail(400, tooMany);
    // Read every table before anything is written, one at a time (an organisation has few places): none goes missing quietly.
    const sheets: ParsedSheet[] = [];
    for (const e of csvs) {
      const name = e.name.split("/").pop()!;
      try {
        sheets.push(...(await parseSpreadsheetBuffer(name, e.data, { who: { org: user.workspaceId } })));
      } catch (err) {
        if (!(err instanceof SpreadsheetError)) throw err;
        return fail(err instanceof SpreadsheetBusy ? 503 : 400, `“${name}”: ${err.message}`);
      }
    }
    const list: NewPage[] = [];
    const states = await importMarkdownPages(tree.map((p) => p.markdown), { org: user.workspaceId });
    tree.forEach((p, i) => list.push({ id: p.id, parentId: p.parentId, title: p.title, iconEmoji: null, coverUrl: null, coverPosition: 50, options: {}, state: states[i] }));
    const pageId = list.length ? await db.transaction((tx) => insertPages(tx, user, home, target.data.parentId, list)) : null;
    let tableId: string | null = null;
    if (sheets.length) {
      const config = { dateOrder: "dmy", sheets: previewSheets(sheets, "dmy").map((p, index) => ({ index, name: p.name, columns: p.columns.map((c) => ({ header: c.header, type: c.type })) })) };
      tableId = (await importIntoNewTables(user, home, target.data.parentId, sheets, config)).databaseId;
    }
    return Response.json({ id: pageId ?? tableId, count: list.length, tables: sheets.length, skipped: [] }, { status: 201 });
  } catch (e) {
    if (e instanceof ParseBusy) return fail(503, e.message);
    if (e instanceof AppError) return fail(e.code === "NOT_FOUND" ? 404 : 400, e.message);
    throw e;
  }
}
