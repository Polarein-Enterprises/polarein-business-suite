/*
 * GET /api/meetings/recordings/[id]/audio/[channel]: the recording's audio for the player, with byte ranges so
 * seeking works. Needs view access and audio in the person's scope (src/server/meetings/admin.ts audioFile).
 * Never publicly cached.
 */
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { parseRange } from "@/lib/files";
import { audioFile } from "@/server/meetings/admin";
import { MeetingError } from "@/server/meetings/core";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request, ctx: { params: Promise<{ id: string; channel: string }> }) {
  const { id, channel } = await ctx.params;
  let f;
  try {
    f = await audioFile(await getCurrentUser(), id, channel);
  } catch (e) {
    if (e instanceof MeetingError || (e && typeof e === "object" && "issues" in e)) return Response.json({ error: "This audio doesn't exist or you can't play it." }, { status: 404 });
    throw e;
  }
  const headers = new Headers({ "Content-Type": f.mime.startsWith("audio/") || f.mime.startsWith("video/") ? f.mime : "application/octet-stream", "Cache-Control": "private, no-store", "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff" });
  const range = parseRange(request.headers.get("range"), f.size);
  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${f.size}`);
    return new Response(null, { status: 416, headers });
  }
  const stream = (r?: { start: number; end: number }) => Readable.toWeb(createReadStream(f.file, r)) as ReadableStream<Uint8Array>;
  if (range) {
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${f.size}`);
    headers.set("Content-Length", String(range.end - range.start + 1));
    return new Response(stream(range), { status: 206, headers });
  }
  headers.set("Content-Length", String(f.size));
  return new Response(stream(), { headers });
}
