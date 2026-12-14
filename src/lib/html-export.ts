/*
 * 5B HTML export of a page tree (page ⋯ ▸ Export ▸ HTML): one standalone .html per page in the Markdown export's
 * layout (Page.html, Page/Child.html) plus the files the pages show under assets/, linked relatively, so the
 * unzipped folder works offline. Pure.
 * Escaping: bodies come from BlockNote's HTML export (server/blocknote-worker.mjs), whose DOM serializer escapes
 * text and attribute values; titles are escaped here. cleanHtml then drops whatever could run (script-like
 * elements, on* handlers, URLs that aren't http(s), mailto, tel, fragments or paths), and a CSP meta forbids
 * scripts in the file anyway.
 */
import { fileName, treePaths } from "./md-tree";
import type { ZipEntry } from "./zip";

export type HtmlPage = { key: string; parent: string | null; title: string; icon: string | null; cover: string | null; html: string };
export type Asset = { id: string; name: string; data: Uint8Array };

const ENT: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ENT[c]);

const FILE_URL = /\/api\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g;
/** Ids of uploaded files (/api/files/<id>) the HTML points at. */
export const fileIdsIn = (html: string) => [...new Set([...html.matchAll(FILE_URL)].map((m) => m[1]))];

const TAG = /<([a-z][a-z0-9-]*)((?:\s+[^\s"'=<>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/gi;
const ATTR = /\s+([^\s"'=<>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;
const BANNED = new Set(["script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "meta", "link", "form", "noscript", "template"]);
const URL_ATTRS = new Set(["href", "src", "poster", "action", "formaction", "xlink:href", "background", "cite", "data"]);
const NAMED: Record<string, string> = { amp: "&", quot: '"', lt: "<", gt: ">", apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n" };
const decode = (v: string) =>
  v.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(Number.parseInt(e[1].toLowerCase() === "x" ? e.slice(2) : e.slice(1), e[1].toLowerCase() === "x" ? 16 : 10) || 0xfffd) : (NAMED[e.toLowerCase()] ?? m),
  );
/** A URL a browser won't run: no scheme (a path or fragment), or http(s), mailto, tel. Control characters and spaces are ignored, as browsers do. */
const safeUrl = (v: string) => {
  const u = v.replace(/[\u0000- \u007f]/g, "");
  return !/^[^/?#]*:/.test(u) || /^(https?|mailto|tel):/i.test(u);
};

/**
 * The HTML without anything that could run, and each URL attribute passed through `link` (null drops it).
 * Tags inside text are already &lt;-escaped by the serializer, so only real tags match.
 */
export function cleanHtml(html: string, link: (url: string) => string | null = (u) => u): string {
  return html.replace(TAG, (_, name: string, attrs: string, slash: string) => {
    if (BANNED.has(name.toLowerCase())) return "";
    const kept = [...attrs.matchAll(ATTR)].flatMap(([, a, raw]) => {
      const n = a.toLowerCase();
      if (n.startsWith("on") || n === "srcset" || n === "srcdoc" || n === "formaction") return [];
      if (raw === undefined) return [` ${a}`];
      if (!URL_ATTRS.has(n)) return [` ${a}=${raw}`];
      const v = decode(raw.replace(/^["']|["']$/g, "").trim());
      const out = safeUrl(v) ? link(v) : null;
      return out === null ? [] : [` ${a}="${escapeHtml(out)}"`];
    });
    return `<${name}${kept.join("")}${slash ? " /" : ""}>`;
  });
}

const CSS = `
:root{color-scheme:light dark;--ink:#1f1f1f;--ink2:#5c5c5c;--line:#e3e3e3;--bg:#fff;--soft:#f6f6f4}
@media (prefers-color-scheme:dark){:root{--ink:#ececec;--ink2:#a3a3a3;--line:#333;--bg:#141414;--soft:#1d1d1d}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans",sans-serif}
main{max-width:720px;margin:0 auto;padding:48px 24px 96px}
h1{font-size:2em;line-height:1.2;margin:0 0 24px}
img,video{max-width:100%;height:auto}
.cover{display:block;width:100%;max-height:240px;object-fit:cover;margin-bottom:32px;border-radius:4px}
a{color:inherit;text-underline-offset:2px}
blockquote{margin:16px 0;padding:2px 16px;border-left:3px solid var(--line);color:var(--ink2)}
blockquote[data-callout]{border:1px solid var(--line);border-radius:4px;background:var(--soft);padding:12px 16px;color:var(--ink)}
.pbs-columns{display:flex;gap:24px}.pbs-column{flex:1;min-width:0}
@media (max-width:600px){.pbs-columns{display:block}}
table{border-collapse:collapse;margin:16px 0}td,th{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}
pre{background:var(--soft);padding:12px 16px;border-radius:4px;overflow-x:auto}code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em}
figure{margin:16px 0}figure[data-pbs-video] a{position:relative;display:block;text-decoration:none}
[data-pbs-video-play]{position:absolute;inset:0;display:grid;place-items:center;font-size:40px;color:#fff;text-shadow:0 1px 6px rgba(0,0,0,.6)}
[data-pbs-video-blank]{display:block;aspect-ratio:16/9;background:var(--soft)}
figcaption,[data-pbs-component]{color:var(--ink2);font-size:.875em}
[data-pbs-component]{border:1px dashed var(--line);border-radius:4px;padding:8px 12px}
[data-pbs-mention]{color:var(--ink2)}
`;

/** One standalone page. Scripts can't run: the CSP allows only inline styles, images and media. */
export function htmlDocument(title: string, icon: string | null, body: string): string {
  const head = `${icon ? `${escapeHtml(icon)} ` : ""}${escapeHtml(title || "Untitled")}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src * data: blob:; media-src * data: blob:; style-src 'unsafe-inline'">
<title>${escapeHtml(title || "Untitled")}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<h1>${head}</h1>
${body}
</main>
</body>
</html>
`;
}

const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/**
 * Zip entries for the tree: each page's .html, then the assets. Links between exported pages and to exported files
 * become relative; other same-origin links become absolute on `origin` (they need PBS). Video posters proxied
 * through /api/thumb point back at their https source.
 */
export function htmlTreeToFiles(pages: HtmlPage[], assets: Asset[], origin: string): ZipEntry[] {
  const placed = treePaths(pages);
  const pathOf = new Map(placed.map((p) => [p.key, p.path]));
  const assetPath = new Map(assets.map((a) => [a.id, `assets/${a.id}/${fileName(a.name)}`]));
  const out: ZipEntry[] = placed.map((p) => {
    const up = "../".repeat(p.path.split("/").length - 1);
    const link = (url: string): string | null => {
      let m = /^\/api\/files\/([0-9a-f-]{36})(?:[?#].*)?$/.exec(url);
      if (m) return assetPath.has(m[1]) ? up + encPath(assetPath.get(m[1])!) : origin + url;
      m = /^\/api\/thumb\?u=([^&#]+)/.exec(url);
      if (m) {
        try {
          const src = decodeURIComponent(m[1]);
          return /^https:\/\//i.test(src) ? src : null;
        } catch {
          return null;
        }
      }
      m = /^\/p\/([0-9a-f-]{36})(#.*)?$/.exec(url);
      if (m && pathOf.has(m[1])) return `${up}${encPath(pathOf.get(m[1])!)}.html${m[2] ?? ""}`;
      return /^\/(?!\/)/.test(url) ? origin + url : url;
    };
    const cover = p.cover && /^\/api\/files\/[0-9a-f-]{36}$/.test(p.cover) ? `<img class="cover" src="${p.cover}" alt="">` : "";
    return { name: `${p.path}.html`, data: new TextEncoder().encode(htmlDocument(p.title, p.icon, cleanHtml(cover + p.html, link))) };
  });
  for (const a of assets) out.push({ name: assetPath.get(a.id)!, data: a.data });
  return out;
}
