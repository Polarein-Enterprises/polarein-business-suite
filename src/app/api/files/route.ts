/*
 * POST /api/files: multipart form-data with `file` and optional `pageId`.
 * Returns { id, url, name, size, mime }. Errors are { error } with a plain message.
 * iPhone HEIC/HEIF photos are stored as JPEG named <name>.jpg (src/server/heic.ts).
 */
import { z } from "zod";
import { cappedForm, isTooLarge } from "@/lib/capped-body";
import { cleanName, resolveMime } from "@/lib/files";
import { saveFile } from "@/server/files";
import { uploadLimit } from "@/server/general/upload-limit";
import { normalizeImage } from "@/server/heic";
import { AppError } from "@/server/pages";
import { ParseBusy } from "@/server/parse-worker";
import { assertSameOrigin } from "@/server/assert-origin";
import { getCurrentUser } from "@/server/session";

const fail = (status: number, error: string) => Response.json({ error }, { status });
const STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, VALIDATION: 400, CONFLICT: 409, LIMIT: 413 } as const;

/** The organisation's limit, asked by the browser before it refuses a file over the built-in 25 MB. */
export async function GET() {
  const user = await getCurrentUser();
  return Response.json({ maxMb: (await uploadLimit(user.workspaceId)).mb }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const crossSite = assertSameOrigin(request);
  if (crossSite) return crossSite;
  // ponytail: the body is buffered in memory (capped while it streams, so a chunked request can't skip the limit).
  // Stream to disk (busboy) if the 100 MB ceiling is ever raised. Signed-in first: nobody unknown gets a byte read.
  const user = await getCurrentUser();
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
  if (!(file instanceof File)) return fail(400, "Choose a file to upload.");
  if (file.size > limit.bytes) return fail(413, TOO_BIG);
  if (file.size === 0) return fail(400, "This file is empty.");
  const pageId = z.uuid().nullable().safeParse(form!.get("pageId") || null);
  if (!pageId.success) return fail(400, "That page id isn't valid.");

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const upload = await normalizeImage({ bytes, name: cleanName(file.name), mime: resolveMime(bytes, file.type) }, { org: user.workspaceId }).catch((e) => {
      if (e instanceof ParseBusy) throw e;
      return null;
    });
    if (!upload) return fail(400, "Couldn't read this HEIC photo. Export it as JPEG and try again.");
    const row = await saveFile(user, { ...upload, pageId: pageId.data });
    return Response.json({ id: row.id, url: `/api/files/${row.id}`, name: row.name, size: row.size, mime: row.mime }, { status: 201 });
  } catch (e) {
    if (e instanceof ParseBusy) return fail(503, e.message);
    if (e instanceof AppError) return fail(STATUS[e.code], e.message);
    throw e;
  }
}
