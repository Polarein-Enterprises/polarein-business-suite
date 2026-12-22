/*
 * URLs that come from page content, table cells or uploads go into href/src only through these two checks, so a
 * stored "javascript:", "data:" or "vbscript:" value can never run. Pure.
 * server/safe-href.mjs (the page converter's worker can't import TypeScript) holds a copy of safeHref;
 * src/lib/safe-url.test.ts asserts both agree.
 */

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const OWN_FILE = new RegExp(`^(?:/api/files/${UUID}|/s/[A-Za-z0-9_-]{16,64}/f/${UUID})(?:\\?[^\\s#]*)?$`, "i");
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

/** Browsers ignore control characters and spaces around and inside a scheme ("\tJaVa\nScript:"), so look at the URL without them. */
const squash = (u: string) => u.replace(/[\u0000-\u0020\u007f-\u009f\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/g, "");

/** The URL (trimmed) if it is http(s), mailto, tel or a same-origin path ("/x", not "//host" or "/\host"); otherwise undefined. */
export function safeHref(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  const u = squash(url);
  const scheme = SCHEME.exec(u)?.[1].toLowerCase();
  if (scheme) return ["http", "https", "mailto", "tel"].includes(scheme) ? url.trim() : undefined;
  return /^\/(?![/\\])/.test(u) ? url.trim() : undefined;
}

/** For src attributes (img, video, audio, iframe): one of our own file routes, or an https URL. Anything else is undefined. */
export function safeMediaUrl(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  const u = url.trim();
  if (OWN_FILE.test(u)) return u;
  if (u !== squash(u) || !URL.canParse(u)) return undefined;
  const parsed = new URL(u);
  return parsed.protocol === "https:" && parsed.hostname && !parsed.username && !parsed.password ? u : undefined;
}

/** Only our own file route may go in a frame: same origin, content-checked by the file route (see src/app/api/files/[id]/route.ts). */
export const isOwnFileUrl = (url: unknown): url is string => typeof url === "string" && OWN_FILE.test(url.trim());

/** True if any `href` anywhere in this JSON (a comment body's inline content) fails safeHref. Comment bodies are refused when it is. */
export function hasUnsafeLink(node: unknown, depth = 0): boolean {
  if (depth > 20 || node === null || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some((n) => hasUnsafeLink(n, depth + 1));
  return Object.entries(node).some(([k, v]) => (k === "href" ? safeHref(v) === undefined : hasUnsafeLink(v, depth + 1)));
}
