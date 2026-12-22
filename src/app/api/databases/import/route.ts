/*
 * POST /api/databases/import?op=parse|check|import (7.2.12, TB-12): multipart with `file` (.csv, .tsv, .xlsx up to
 * 10 MB) and `config` (JSON, see src/server/import-actions.ts).
 * Target in the query: mode=existing&databaseId (into that table: needs Can edit), or mode=new with `teamspaceId` /
 * `parentId`, or with `databaseId` for "next to this table" (same teamspace and parent); new tables need the right
 * to add pages there. Access is checked before the body is read; the body is streamed through an
 * 11 MB cap (Content-Length isn't trusted). The file is sent again for each step, so rows never cross the wire.
 * parse → { sheets: SheetPreview[] }; check → { matches, cellErrors, … }; import → { databaseIds, inserted, … }.
 */
import { z } from "zod";
import { capStream, TooLargeError } from "@/lib/forms";
import { MAX_IMPORT_BYTES } from "@/lib/import-types";
import { checkImportDuplicates, importIntoNewTables, importIntoTable, previewSheets, type ImportOptions } from "@/server/import-actions";
import { resolveHome } from "@/server/page-data";
import { AppError, requirePage } from "@/server/pages";
import { assertSameOrigin } from "@/server/assert-origin";
import { getCurrentUser } from "@/server/session";
import { parseSpreadsheetBuffer, SpreadsheetBusy, SpreadsheetError } from "@/server/spreadsheet";

const fail = (status: number, error: string) => Response.json({ error }, { status });
const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, VALIDATION: 400, CONFLICT: 409, LIMIT: 413 } as const;
const MAX_BODY = MAX_IMPORT_BYTES + 1024 * 1024; // 11 MB: the file plus the form fields
const TOO_BIG = `Files up to ${MAX_IMPORT_BYTES / 1024 / 1024} MB can be imported.`;
const query = z.object({
  op: z.enum(["parse", "check", "import"]),
  mode: z.enum(["existing", "new"]),
  databaseId: z.uuid().nullable(),
  teamspaceId: z.uuid().nullable(),
  parentId: z.uuid().nullable(),
});

export async function POST(request: Request) {
  const crossSite = assertSameOrigin(request);
  if (crossSite) return crossSite;
  const url = new URL(request.url);
  const q = query.safeParse({
    op: url.searchParams.get("op"),
    mode: url.searchParams.get("mode"),
    databaseId: url.searchParams.get("databaseId") || null,
    teamspaceId: url.searchParams.get("teamspaceId") || null,
    parentId: url.searchParams.get("parentId") || null,
  });
  if (!q.success) return fail(400, "That import request isn't valid.");
  if (Number(request.headers.get("content-length")) > MAX_BODY) return fail(413, TOO_BIG);
  const { op, mode, databaseId, teamspaceId } = q.data;
  let parentId = q.data.parentId;

  try {
    const user = await getCurrentUser();
    // H1: access on the target first, so nobody gets a file parsed (or a duplicate check) without it.
    const near = databaseId ? await requirePage(user, databaseId, mode === "existing" ? "edit" : "view") : null;
    if (near && (near.kind !== "database" || near.deletedAt)) throw new AppError("NOT_FOUND", "This table doesn't exist or you can't open it.");
    let table = null;
    let home = null;
    if (mode === "existing") {
      if (!near) throw new AppError("VALIDATION", "Choose a table to import into.");
      table = near;
    } else {
      if (op === "check") throw new AppError("VALIDATION", "Duplicates are checked only when importing into a table.");
      if (near) parentId = near.parentId;
      // Edit on the parent (which can't be a table) or on the teamspace; neither: my own My pages.
      home = await resolveHome(user, near ? { teamspaceId: near.teamspaceId, parentId } : { teamspaceId, parentId });
    }

    if (!request.body) return fail(400, "Choose a .csv or .xlsx file.");
    let form: FormData;
    try {
      form = await new Response(capStream(request.body, MAX_BODY), { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData();
    } catch (e) {
      if (e instanceof TooLargeError || (e as { cause?: unknown })?.cause instanceof TooLargeError) return fail(413, TOO_BIG);
      return fail(400, "That upload couldn't be read. Try again.");
    }
    const file = form.get("file");
    if (!(file instanceof File)) return fail(400, "Choose a .csv or .xlsx file.");
    if (file.size === 0) return fail(400, "This file is empty.");
    if (file.size > MAX_IMPORT_BYTES) return fail(413, TOO_BIG);
    let config: unknown = {};
    try {
      const raw = form.get("config");
      if (typeof raw === "string" && raw) config = JSON.parse(raw);
    } catch {
      return fail(400, "The import settings couldn't be read.");
    }

    const header = (config as { header?: unknown } | null)?.header !== false; // "First line is headers"
    const sheets = await parseSpreadsheetBuffer(file.name, new Uint8Array(await file.arrayBuffer()), { header, who: { org: user.workspaceId } });
    if (!sheets.length) return fail(400, "No sheets or rows found in that file.");

    if (op === "parse") {
      const order = (config as { dateOrder?: unknown } | null)?.dateOrder === "mdy" ? "mdy" : "dmy";
      return Response.json({ sheets: previewSheets(sheets, order) });
    }
    if (op === "check") return Response.json(await checkImportDuplicates(user, table!, sheets, config));
    const run = (o: ImportOptions) => (table ? importIntoTable(user, table, sheets, config, o) : importIntoNewTables(user, home!, parentId, sheets, config, o));
    if (url.searchParams.get("progress") !== "1") return Response.json(await run({ cancelled: () => request.signal.aborted }), { status: 201 });
    // TB-12: a progress bar. One JSON object a line: { done, total } per batch, then { result } or { error }.
    let gone = false;
    const stream = new ReadableStream({
      async start(c) {
        const send = (line: object) => {
          try {
            c.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
          } catch {
            gone = true; // the person closed the dialog
          }
        };
        try {
          send({ result: await run({ onProgress: (done, total) => send({ done, total }), cancelled: () => gone || request.signal.aborted }) });
        } catch (e) {
          if (!(e instanceof AppError || e instanceof z.ZodError)) console.error(e);
          send({ error: e instanceof AppError ? e.message : e instanceof z.ZodError ? (e.issues[0]?.message ?? "Check the import settings and try again.") : "The import failed. Try again." });
        }
        if (!gone) c.close();
      },
      cancel() {
        gone = true;
      },
    });
    return new Response(stream, { status: 201, headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof SpreadsheetError) return fail(e instanceof SpreadsheetBusy ? 503 : 400, e.message);
    if (e instanceof AppError) return fail(STATUS[e.code], e.message);
    if (e instanceof z.ZodError) return fail(400, e.issues[0]?.message ?? "Check the import settings and try again.");
    throw e;
  }
}
