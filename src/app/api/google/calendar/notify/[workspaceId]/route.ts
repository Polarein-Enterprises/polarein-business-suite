/*
 * POST /api/google/calendar/notify/<workspaceId>: Google's push notification for a calendar (7.4 CA-1 logic 6). No session: the
 * channel token (HMAC of workspace and channel, timing-safe compare) is the proof, and the channel's row must belong to this
 * workspace. Anything wrong is a bare 401; nothing is echoed. The body is never read, and an oversized one is refused.
 */
import { after } from "next/server";
import { z } from "zod";
import { handleGoogleNotification, queueCalendarSync } from "@/server/calendar/sync";

const MAX_BODY = 4096;

export async function POST(req: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
  const workspaceId = z.string().uuid().safeParse((await params).workspaceId);
  if (!workspaceId.success) return new Response(null, { status: 401 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return new Response(null, { status: 413 });
  try {
    const status = await handleGoogleNotification(
      { workspaceId: workspaceId.data, channelId: req.headers.get("x-goog-channel-id"), resourceState: req.headers.get("x-goog-resource-state"), token: req.headers.get("x-goog-channel-token") },
      (id) => after(() => queueCalendarSync(id)), // answer 200 at once; ten notifications in a second make one sync
    );
    return new Response(null, { status });
  } catch (e) {
    console.error("[calendar-notify]", e instanceof Error ? e.message : e);
    return new Response(null, { status: 401 });
  }
}
