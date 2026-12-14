/*
 * WS-14 embeds: turn a link someone pasted into the provider's official embed URL, or null.
 * Only the patterns below produce an iframe, and every result is checked against EMBED_HOSTS again
 * at render (isAllowedEmbedSrc), so a co-editor's block JSON can't frame an arbitrary site.
 */

export type Embed = { provider: string; src: string; height: number | "video" };

/** Hosts an embed iframe may load from (https only). */
export const EMBED_HOSTS = new Set([
  "www.youtube-nocookie.com",
  "player.vimeo.com",
  "embed.figma.com",
  "www.loom.com",
  "www.google.com",
  "maps.google.com",
  "codepen.io",
  "platform.twitter.com",
  "open.spotify.com",
  "codesandbox.io",
  "miro.com",
]);

export function isAllowedEmbedSrc(src: string): boolean {
  try {
    const u = new URL(src);
    return u.protocol === "https:" && EMBED_HOSTS.has(u.hostname) && !u.username && !u.password && !u.port;
  } catch {
    return false;
  }
}

const ID = /^[\w-]+$/;
const host = (u: URL) => u.hostname.replace(/^(www\.|m\.)/, "");

export function toEmbed(input: string): Embed | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const h = host(u);
  const parts = u.pathname.split("/").filter(Boolean);
  const out = (provider: string, src: string, height: Embed["height"] = "video"): Embed | null => (isAllowedEmbedSrc(src) ? { provider, src, height } : null);

  const video = videoRef(u.href);
  if (video) return out(video.provider, playerSrc(video));
  if (["youtube.com", "youtu.be", "youtube-nocookie.com", "vimeo.com", "player.vimeo.com"].includes(h)) return null;
  if (h === "figma.com" && ["file", "design", "proto", "board", "slides"].includes(parts[0]) && parts[1] && ID.test(parts[1])) {
    return out("Figma", `https://embed.figma.com/${parts[0]}/${parts[1]}?embed-host=pbs${u.searchParams.get("node-id") ? `&node-id=${encodeURIComponent(u.searchParams.get("node-id")!)}` : ""}`, 450);
  }
  if ((h === "google.com" || h === "maps.google.com") && (parts[0] === "maps" || h === "maps.google.com")) {
    const rest = h === "maps.google.com" ? parts : parts.slice(1);
    if (rest[0] === "embed" && u.searchParams.get("pb")) return out("Google Maps", `https://www.google.com/maps/embed?pb=${encodeURIComponent(u.searchParams.get("pb")!)}`, 400);
    const at = rest.find((p) => p.startsWith("@"))?.slice(1).split(",");
    const place = rest[0] === "place" && rest[1] ? decodeURIComponent(rest[1]).replace(/\+/g, " ") : null;
    const q = place ?? u.searchParams.get("q") ?? (at && at.length >= 2 ? `${at[0]},${at[1]}` : null);
    if (!q) return null;
    const z = at?.[2]?.endsWith("z") ? `&z=${Number.parseInt(at[2], 10)}` : "";
    return out("Google Maps", `https://maps.google.com/maps?q=${encodeURIComponent(q)}${z}&output=embed`, 400);
  }
  if (h === "codepen.io" && (parts[1] === "pen" || parts[1] === "embed") && ID.test(parts[0] ?? "") && ID.test(parts[2] ?? "")) {
    return out("CodePen", `https://codepen.io/${parts[0]}/embed/${parts[2]}?default-tab=result`, 400);
  }
  if ((h === "x.com" || h === "twitter.com" || h === "mobile.twitter.com") && parts[1] === "status" && /^\d+$/.test(parts[2] ?? "")) {
    return out("X", `https://platform.twitter.com/embed/Tweet.html?id=${parts[2]}&theme=dark&dnt=true`, 560);
  }
  if (h === "open.spotify.com") {
    const [kind, id] = parts[0] === "embed" ? parts.slice(1) : parts;
    if (["track", "album", "playlist", "episode", "show", "artist"].includes(kind) && id && ID.test(id)) return out("Spotify", `https://open.spotify.com/embed/${kind}/${id}`, kind === "track" || kind === "episode" ? 152 : 352);
  }
  if (h === "codesandbox.io") {
    const id = parts[0] === "s" || parts[0] === "embed" ? parts[1] : parts[0] === "p" && parts[1] === "sandbox" ? parts[2] : null;
    if (id && ID.test(id)) return out("CodeSandbox", `https://codesandbox.io/embed/${id}`, 500);
  }
  if (h === "miro.com" && parts[0] === "app" && parts[1] === "board" && parts[2] && /^[\w=-]+$/.test(parts[2])) {
    return out("Miro", `https://miro.com/app/live-embed/${parts[2]}/`, 450);
  }
  return null;
}

/** A pasted string that is one http(s) link and nothing else. */
export function bareUrl(text: string): string | null {
  const t = text.trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return null;
  try {
    return new URL(t).href;
  } catch {
    return null;
  }
}

/* Video embeds (YouTube, Vimeo, Loom): the lite player shows a thumbnail and loads the iframe on click. ---- */

export type VideoProvider = "YouTube" | "Vimeo" | "Loom";
export type VideoRef = { provider: VideoProvider; id: string; start: number };

/** "90", "1:30", "1:02:03", "1m30s", "2h" as seconds; null when it isn't a time. */
export function parseTime(input: string): number | null {
  const t = input.trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  if (/^\d+(:[0-5]?\d){1,2}$/.test(t)) return t.split(":").reduce((a, p) => a * 60 + Number(p), 0);
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m && (m[1] || m[2] || m[3]) ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : null;
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const mm = String(Math.floor(s / 60) % 60), ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** The provider, video id and start time (t= / start= / #t=) of a YouTube, Vimeo or Loom link, or null. */
export function videoRef(input: string): VideoRef | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const h = host(u);
  const parts = u.pathname.split("/").filter(Boolean);
  const hash = new URLSearchParams(u.hash.slice(1));
  const start = parseTime(u.searchParams.get("t") ?? u.searchParams.get("start") ?? hash.get("t") ?? "") ?? 0;
  if (h === "youtube.com" || h === "youtu.be" || h === "youtube-nocookie.com") {
    const id = h === "youtu.be" ? parts[0] : parts[0] === "watch" ? u.searchParams.get("v") : ["shorts", "embed", "live", "v"].includes(parts[0]) ? parts[1] : null;
    return id && ID.test(id) ? { provider: "YouTube", id, start } : null;
  }
  if (h === "vimeo.com" || h === "player.vimeo.com") {
    const id = parts.find((p) => /^\d+$/.test(p));
    return id ? { provider: "Vimeo", id, start } : null;
  }
  if (h === "loom.com" && (parts[0] === "share" || parts[0] === "embed") && parts[1] && ID.test(parts[1])) return { provider: "Loom", id: parts[1], start };
  return null;
}

export type PlayerOptions = { autoplay?: boolean; muted?: boolean; loop?: boolean; controls?: boolean; start?: number };

/** The provider's player URL with our play options as its own query parameters. */
export function playerSrc(v: VideoRef, o: PlayerOptions = {}): string {
  const start = Math.floor(o.start || v.start);
  const q = new URLSearchParams();
  const flag = (k: string, on?: boolean, val = "1") => on && q.set(k, val);
  if (v.provider === "YouTube") {
    if (start > 0) q.set("start", String(start));
    flag("autoplay", o.autoplay);
    flag("mute", o.muted);
    if (o.loop) q.set("loop", "1"), q.set("playlist", v.id); // YouTube loops a single video only as a playlist of one
    flag("controls", o.controls === false, "0");
    if (Object.keys(o).length) q.set("enablejsapi", "1"), q.set("playsinline", "1"), q.set("rel", "0"); // jsapi: default speed
    const qs = q.toString();
    return `https://www.youtube-nocookie.com/embed/${v.id}${qs ? `?${qs}` : ""}`;
  }
  if (v.provider === "Vimeo") {
    flag("autoplay", o.autoplay);
    flag("muted", o.muted);
    flag("loop", o.loop);
    flag("controls", o.controls === false, "0");
    const qs = q.toString();
    return `https://player.vimeo.com/video/${v.id}${qs ? `?${qs}` : ""}${start > 0 ? `#t=${start}s` : ""}`;
  }
  flag("autoplay", o.autoplay);
  flag("muted", o.muted);
  if (start > 0) q.set("t", String(start));
  const qs = q.toString();
  return `https://www.loom.com/embed/${v.id}${qs ? `?${qs}` : ""}`;
}

/** Hosts the thumbnail proxy (/api/thumb) may fetch from (https only). */
export const THUMB_HOSTS = new Set(["i.ytimg.com", "i.vimeocdn.com", "cdn.loom.com"]);

export function isThumbSrc(src: string): boolean {
  try {
    const u = new URL(src);
    return u.protocol === "https:" && THUMB_HOSTS.has(u.hostname) && !u.username && !u.password && !u.port;
  } catch {
    return false;
  }
}

export const youtubeThumb = (id: string) => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;

/** What an <img> shows for a stored thumbnail: our own upload as is, an allowed provider image through the proxy, else nothing. */
export function thumbSrc(stored: string): string {
  if (/^\/api\/files\/[0-9a-f-]{36}$/.test(stored)) return stored;
  return isThumbSrc(stored) ? `/api/thumb?u=${encodeURIComponent(stored)}` : "";
}
