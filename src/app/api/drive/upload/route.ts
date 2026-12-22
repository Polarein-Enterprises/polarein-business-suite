/*
 * POST /api/drive/upload?pageId=&folderId= (7.5 GW-3): saves one file to Drive as the signed-in person. The file is the raw request
 * body, streamed straight into the resumable uploader in 8 MiB chunks (never held whole). Headers: x-pbs-name (URI-encoded) and
 * x-pbs-size (bytes); content-type is the browser's guess, replaced by the type found from the first bytes. Over the cap is
 * refused before the body is read. Returns { id, url, linkId, name, mime, size, folderName } or { error, code }.
 */
import { z } from "zod";
import { cleanName, resolveMime } from "@/lib/files";
import { isDriveId } from "@/lib/drive";
import { capStream } from "@/lib/forms";
import { isTooLarge } from "@/lib/capped-body";
import { uploadLimit } from "@/server/general/upload-limit";
import { AppError } from "@/server/pages";
import { DriveError, type DriveErrorCode } from "@/server/google/drive-client";
import { uploadTooBig, uploadFileToDrive } from "@/server/google/drive-upload-dest";
import { assertSameOrigin } from "@/server/assert-origin";
import { getCurrentUser } from "@/server/session";

const fail = (status: number, error: string, code?: string) => Response.json({ error, code }, { status });
const STATUS: Record<DriveErrorCode, number> = { NOT_CONNECTED: 403, NEEDS_RECONNECT: 403, SCOPE_MISSING: 403, FORBIDDEN: 403, NOT_FOUND: 404, VALIDATION: 400, CONFLICT: 409, LIMIT: 413, GOOGLE_UNAVAILABLE: 502 };
const APP_STATUS = { NOT_FOUND: 404, FORBIDDEN: 403, VALIDATION: 400, CONFLICT: 409, LIMIT: 413 } as const;

export async function POST(request: Request) {
  const crossSite = assertSameOrigin(request);
  if (crossSite) return crossSite;
  const user = await getCurrentUser();
  if (user.role === "guest") return fail(403, "Google Drive isn't available to guests.", "FORBIDDEN");
  const q = new URL(request.url).searchParams;
  const pageId = z.uuid().safeParse(q.get("pageId"));
  const folderId = z.string().refine(isDriveId).safeParse(q.get("folderId"));
  const size = Number(request.headers.get("x-pbs-size"));
  if (!pageId.success || !folderId.success || !Number.isInteger(size)) return fail(400, "Choose a file and a folder.", "VALIDATION");
  const limit = await uploadLimit(user.workspaceId);
  if (size > limit.bytes) return fail(413, uploadTooBig(limit.mb), "LIMIT");
  if (size <= 0 || !request.body) return fail(400, "This file is empty.", "VALIDATION");
  let name = "file";
  try {
    name = cleanName(decodeURIComponent(request.headers.get("x-pbs-name") ?? ""));
  } catch {}

  // Read the first chunk to find the real type, then put it back in front of the rest.
  const body = capStream(request.body, size);
  const reader = body.getReader();
  let head: Uint8Array = new Uint8Array(0);
  while (head.length < 64) {
    const r = await reader.read().catch(() => ({ done: true as const, value: undefined }));
    if (r.done) break;
    head = head.length ? new Uint8Array(Buffer.concat([head, r.value])) : r.value;
    if (r.value.length > 64) break;
  }
  const mime = resolveMime(head, request.headers.get("content-type") ?? "");
  async function* source() {
    yield head;
    for (;;) {
      const r = await reader.read();
      if (r.done) return;
      yield r.value;
    }
  }
  try {
    const d = await uploadFileToDrive(user, { pageId: pageId.data, folderId: folderId.data, name, mime, size, source: source() });
    return Response.json({ id: d.fileId, url: d.url, linkId: d.linkId, name: d.name, mime: d.mime, size: d.size, folderName: d.folderName }, { status: 201 });
  } catch (e) {
    if (e instanceof DriveError) return fail(STATUS[e.code], e.message, e.code);
    if (e instanceof AppError) return fail(APP_STATUS[e.code], e.message, e.code);
    if (isTooLarge(e)) return fail(413, uploadTooBig(limit.mb), "LIMIT");
    console.error("[drive-upload]", e instanceof Error ? e.message : e);
    return fail(500, "Couldn't save the file to Drive. Try again.");
  }
}
