/*
 * GET /api/thumb?u=<image URL>: a video thumbnail from i.ytimg.com, i.vimeocdn.com or cdn.loom.com (THUMB_HOSTS,
 * src/lib/embeds.ts), served same-origin so pages don't hotlink third parties. Every hop goes through the SSRF
 * guard and must stay on the allowlist; only raster images up to 3 MB come back. No sign-in: public link pages
 * (/s/[token]) show these posters too, and the allowlist keeps it from being an open proxy.
 * A YouTube maxresdefault.jpg that doesn't exist falls back to hqdefault.jpg.
 */
import { isThumbSrc } from "@/lib/embeds";
import { safeFetch } from "@/server/unfurl";

const IMAGE = { accept: "image/avif,image/webp,image/jpeg,image/png,image/gif", type: /^image\/(jpeg|png|webp|gif|avif)\b/i, maxBytes: 3 * 1024 * 1024 };
const fail = (status: number) => new Response(null, { status, headers: { "Cache-Control": "public, max-age=300" } });

async function fetchImage(src: string) {
  const res = await safeFetch(src, IMAGE, (u) => isThumbSrc(u.href));
  return res.status === 200 && res.body.length && !res.truncated ? res : null;
}

export async function GET(request: Request) {
  const src = new URL(request.url).searchParams.get("u") ?? "";
  if (src.length > 1024 || !isThumbSrc(src)) return fail(400);
  try {
    let img = await fetchImage(src);
    if (!img && /^https:\/\/i\.ytimg\.com\/vi\/[\w-]+\/maxresdefault\.jpg$/.test(src)) img = await fetchImage(src.replace("maxresdefault", "hqdefault"));
    if (!img) return fail(404);
    return new Response(new Uint8Array(img.body), {
      headers: {
        "Content-Type": img.type.split(";")[0],
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      },
    });
  } catch {
    return fail(502);
  }
}
