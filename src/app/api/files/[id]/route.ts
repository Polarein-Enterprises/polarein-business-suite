/*
 * GET /api/files/[id]: the file's bytes, if the person can see its page (or its workspace, for files
 * with no page). Only content-checked images, video, audio and PDF are inline; the rest download, so an
 * uploaded SVG or HTML file can't run script on the app's origin. Supports a single byte Range.
 */
import { z } from "zod";
import { contentDisposition, parseRange } from "@/lib/files";
import { openFile, requireFile } from "@/server/files";
import { AppError } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

const notFound = () => Response.json({ error: "This file doesn't exist or you can't open it." }, { status: 404 });

export async function GET(request: Request, ctx: RouteContext<"/api/files/[id]">) {
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return notFound();
  let file;
  try {
    file = await requireFile(await getCurrentUser(), id);
  } catch (e) {
    if (e instanceof AppError) return notFound();
    throw e;
  }
  const stored = await openFile(file.storageKey);
  if (!stored) return notFound();

  const headers = new Headers({
    "Content-Type": file.mime,
    "Content-Disposition": contentDisposition(file.mime, file.name),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=3600",
    "Accept-Ranges": "bytes",
  });
  const range = parseRange(request.headers.get("range"), stored.size);
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${stored.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range) {
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${stored.size}`);
    headers.set("Content-Length", String(range.end - range.start + 1));
    return new Response(stored.stream(range), { status: 206, headers });
  }
  // Next 16 drops Content-Length from route handler responses (send-response.js FORBIDDEN_HEADERS) and sends
  // chunked; kept here so it's right if that changes. Content-Range above still gives video players the total.
  headers.set("Content-Length", String(stored.size));
  return new Response(stored.stream(), { headers });
}
