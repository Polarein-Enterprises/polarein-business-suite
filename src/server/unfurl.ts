import "server-only";
/*
 * WS-14 bookmark cards: fetch a page's Open Graph title, description and favicon on the server.
 * SSRF guard (src/lib/ssrf.ts) on every hop: http(s) and standard ports only, IP literals checked up
 * front, hostnames checked on the address the socket actually connects to (a custom DNS lookup, so a
 * rebinding answer can't slip past), redirects followed by hand (at most 3) and re-checked.
 * Limits: 5 s for the whole thing, the first 512 KB of the body, HTML only.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { checkFetchUrl, isPrivateAddress } from "@/lib/ssrf";

const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

export type Unfurl = { url: string; title: string; description: string; icon: string };

/** DNS lookup that refuses private answers; Node calls it for every connection to a hostname. */
export const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = addresses as unknown as LookupAddress[];
    const bad = list.find((a) => isPrivateAddress(a.address));
    if (bad || !list.length) return callback(Object.assign(new Error("Private address"), { code: "EPRIVATE" }), "", 0);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

function get(url: URL, signal: AbortSignal): Promise<{ status: number; location?: string; type: string; body: string }> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.get(url, { lookup: safeLookup, signal, headers: { "user-agent": "PBS-LinkPreview/1.0", accept: "text/html,application/xhtml+xml", "accept-language": "en" } }, (res) => {
      const status = res.statusCode ?? 0;
      const type = String(res.headers["content-type"] ?? "");
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, location: res.headers.location, type, body: "" });
      }
      if (!/text\/html|application\/xhtml/i.test(type)) {
        res.destroy();
        return resolve({ status, type, body: "" });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        chunks.push(c);
        size += c.length;
        if (size >= MAX_BYTES) res.destroy(); // enough for <head>
      });
      const done = () => resolve({ status, type, body: Buffer.concat(chunks).subarray(0, MAX_BYTES).toString("utf8") });
      res.on("end", done);
      res.on("close", done);
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
      e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e.toLowerCase()] ?? m),
    )
    .replace(/\s+/g, " ")
    .trim();

/** Reads og:/twitter:/plain meta tags, <title> and the icon link out of an HTML head. Exported for tests. */
export function parseHead(html: string, base: URL): Omit<Unfurl, "url"> {
  const head = html.slice(0, html.search(/<\/head>/i) + 1 || html.length);
  const attrs = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)].map((m) => [m[1].toLowerCase(), m[3] ?? m[4] ?? m[5] ?? ""]));
  const metas = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => attrs(m[0]));
  const meta = (...keys: string[]) => {
    for (const k of keys) {
      const hit = metas.find((a) => (a.property ?? a.name ?? "").toLowerCase() === k);
      if (hit?.content) return decode(hit.content);
    }
    return "";
  };
  const title = meta("og:title", "twitter:title") || decode(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const description = meta("og:description", "twitter:description", "description");
  const iconHref = [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => attrs(m[0])).find((a) => /(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/i.test(a.rel ?? ""))?.href;
  let icon = "";
  try {
    const u = new URL(iconHref ? decode(iconHref) : "/favicon.ico", base);
    if (u.protocol === "https:" || u.protocol === "http:") icon = u.href;
  } catch {}
  return { title: title.slice(0, 300), description: description.slice(0, 500), icon };
}

export async function unfurl(raw: string): Promise<Unfurl> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let target = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const checked = checkFetchUrl(target);
    if (!checked.ok) throw new Error(checked.reason);
    const res = await get(checked.url, signal);
    if (res.location && res.status >= 300 && res.status < 400) {
      target = new URL(res.location, checked.url).href;
      continue;
    }
    if (res.status >= 400) throw new Error(`The site answered ${res.status}.`);
    return { url: checked.url.href, ...(res.body ? parseHead(res.body, checked.url) : { title: "", description: "", icon: "" }) };
  }
  throw new Error("Too many redirects.");
}
