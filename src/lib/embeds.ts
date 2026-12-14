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

  if (h === "youtube.com" || h === "youtu.be" || h === "youtube-nocookie.com") {
    const id =
      h === "youtu.be" ? parts[0] : parts[0] === "watch" ? u.searchParams.get("v") : ["shorts", "embed", "live", "v"].includes(parts[0]) ? parts[1] : null;
    if (!id || !ID.test(id)) return null;
    const t = Number.parseInt(u.searchParams.get("t") ?? u.searchParams.get("start") ?? "", 10);
    return out("YouTube", `https://www.youtube-nocookie.com/embed/${id}${t > 0 ? `?start=${t}` : ""}`);
  }
  if (h === "vimeo.com" || h === "player.vimeo.com") {
    const id = parts.find((p) => /^\d+$/.test(p));
    return id ? out("Vimeo", `https://player.vimeo.com/video/${id}`) : null;
  }
  if (h === "figma.com" && ["file", "design", "proto", "board", "slides"].includes(parts[0]) && parts[1] && ID.test(parts[1])) {
    return out("Figma", `https://embed.figma.com/${parts[0]}/${parts[1]}?embed-host=pbs${u.searchParams.get("node-id") ? `&node-id=${encodeURIComponent(u.searchParams.get("node-id")!)}` : ""}`, 450);
  }
  if (h === "loom.com" && (parts[0] === "share" || parts[0] === "embed") && parts[1] && ID.test(parts[1])) {
    return out("Loom", `https://www.loom.com/embed/${parts[1]}`);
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
