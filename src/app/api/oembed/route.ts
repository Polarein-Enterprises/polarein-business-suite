/*
 * GET /api/oembed?url=<YouTube, Vimeo or Loom link>: { provider, title, thumb, duration } for the video embed's
 * preview (src/server/oembed.ts). thumb is the provider's image URL; show it through /api/thumb.
 */
import { videoRef, youtubeThumb } from "@/lib/embeds";
import { videoMeta } from "@/server/oembed";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  await getCurrentUser(); // signed-in people only (dev user until 7.6)
  const v = videoRef(new URL(request.url).searchParams.get("url")?.slice(0, 2048) ?? "");
  if (!v) return Response.json({ error: "Give a YouTube, Vimeo or Loom link." }, { status: 400 });
  try {
    return Response.json({ provider: v.provider, ...(await videoMeta(v)) }, { headers: { "cache-control": "private, max-age=3600" } });
  } catch (e) {
    // YouTube's thumbnail doesn't need oEmbed, so a YouTube preview still works without a title.
    const msg = e instanceof Error && e.message.length < 120 && !/abort|^E[A-Z]+/.test(e.message) ? e.message : "Couldn't reach the video site.";
    return Response.json({ provider: v.provider, title: "", thumb: v.provider === "YouTube" ? youtubeThumb(v.id) : "", duration: 0, error: msg }, { status: 200 });
  }
}
