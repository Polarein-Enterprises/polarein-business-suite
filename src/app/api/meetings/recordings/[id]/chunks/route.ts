/*
 * PUT /api/meetings/recordings/[id]/chunks?channel=mic&seq=3&startMs=30000&durationMs=10000&sha256=<hex>
 * Body: the piece's bytes (Content-Type: its audio type). One 10-second safety-copy piece or one 8 MB upload piece.
 * Idempotent per (channel, seq); answers { ok, sha256 } so the browser drops its local copy only on a match.
 * GET: the pieces already stored, so an interrupted upload resumes from the first missing one.
 */
import { cappedBytes, isTooLarge } from "@/lib/capped-body";
import { MeetingError } from "@/server/meetings/core";
import { chunkProgress, MAX_UPLOAD_CHUNK, uploadRecordingChunk } from "@/server/meetings/service";
import { assertSameOrigin } from "@/server/assert-origin";
import { getCurrentUser } from "@/server/session";

const TOO_LARGE = () => Response.json({ error: "This piece is too large.", code: "LIMIT" }, { status: 413 });
const fail = (e: unknown) => {
  if (e instanceof MeetingError) return Response.json({ error: e.message, code: e.code }, { status: { NOT_FOUND: 404, FORBIDDEN: 403, VALIDATION: 400, CONFLICT: 409, LIMIT: 413 }[e.code] });
  if (e && typeof e === "object" && "issues" in e) return Response.json({ error: "Check the piece's details.", code: "VALIDATION" }, { status: 400 });
  throw e;
};

export async function PUT(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const crossSite = assertSameOrigin(request);
  if (crossSite) return crossSite;
  const { id } = await ctx.params;
  const q = new URL(request.url).searchParams;
  try {
    const user = await getCurrentUser(); // signed in before any body is read
    if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_CHUNK) return TOO_LARGE();
    const bytes = await cappedBytes(request, MAX_UPLOAD_CHUNK);
    const out = await uploadRecordingChunk(user, id, {
      channel: q.get("channel") ?? "",
      seq: Number(q.get("seq")),
      startMs: Number(q.get("startMs") ?? 0),
      durationMs: Number(q.get("durationMs") ?? 0),
      sha256: q.get("sha256") ?? "",
      mime: request.headers.get("content-type") ?? "application/octet-stream",
      bytes,
    });
    return Response.json(out);
  } catch (e) {
    return isTooLarge(e) ? TOO_LARGE() : fail(e);
  }
}

export async function GET(_: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    return Response.json(await chunkProgress(await getCurrentUser(), id));
  } catch (e) {
    return fail(e);
  }
}
