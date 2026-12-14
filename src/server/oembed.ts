import "server-only";
/*
 * Title, thumbnail and length of a YouTube, Vimeo or Loom video from the provider's oEmbed endpoint, fetched
 * through the SSRF-guarded safeFetch (src/server/unfurl.ts). The editor stores the answer in the embed
 * block's props, so each video is asked about about once; this cache only absorbs repeats across tabs.
 * ponytail: in-memory cache per server process (500 links, 24 h). Move it to a table if there's more than one process.
 */
import { isThumbSrc, youtubeThumb, type VideoRef } from "@/lib/embeds";
import { safeFetch } from "./unfurl";

export type VideoMeta = { title: string; thumb: string; duration: number };

const TTL = 24 * 3600 * 1000;
const g = globalThis as unknown as { pbsOembed?: Map<string, { at: number; meta: VideoMeta }> };
const cache = (g.pbsOembed ??= new Map());

const ENDPOINT: Record<VideoRef["provider"], (v: VideoRef) => string> = {
  YouTube: (v) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${v.id}`)}`,
  Vimeo: (v) => `https://vimeo.com/api/oembed.json?width=1280&url=${encodeURIComponent(`https://vimeo.com/${v.id}`)}`,
  Loom: (v) => `https://www.loom.com/v1/oembed?url=${encodeURIComponent(`https://www.loom.com/share/${v.id}`)}`,
};

export async function videoMeta(v: VideoRef): Promise<VideoMeta> {
  const key = `${v.provider}:${v.id}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.meta;
  const res = await safeFetch(ENDPOINT[v.provider](v), { accept: "application/json", type: /json/i, maxBytes: 256 * 1024 });
  if (res.status >= 400 || !res.body.length) throw new Error(res.status === 404 || res.status === 401 || res.status === 403 ? "This video is private or gone." : `The site answered ${res.status}.`);
  const d = JSON.parse(res.body.toString("utf8")) as { title?: unknown; thumbnail_url?: unknown; duration?: unknown };
  const thumb = typeof d.thumbnail_url === "string" && isThumbSrc(d.thumbnail_url) ? d.thumbnail_url : "";
  const meta: VideoMeta = {
    title: typeof d.title === "string" ? d.title.slice(0, 300) : "",
    // YouTube's oEmbed thumbnail is the letterboxed hqdefault; the proxy falls back to it when there's no maxres.
    thumb: v.provider === "YouTube" ? youtubeThumb(v.id) : thumb,
    duration: typeof d.duration === "number" && d.duration > 0 ? Math.round(d.duration) : 0,
  };
  if (cache.size >= 500) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), meta });
  return meta;
}
