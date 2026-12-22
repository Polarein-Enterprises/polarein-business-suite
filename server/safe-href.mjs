/*
 * Copy of safeHref in src/lib/safe-url.ts for the page converter worker, which can't import TypeScript.
 * src/lib/safe-url.test.ts asserts both give the same answers; change them together.
 */
const squash = (u) => u.replace(/[\u0000-\u0020\u007f-\u009f\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff]/g, "");

export function safeHref(url) {
  if (typeof url !== "string") return undefined;
  const u = squash(url);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(u)?.[1].toLowerCase();
  if (scheme) return ["http", "https", "mailto", "tel"].includes(scheme) ? url.trim() : undefined;
  return /^\/(?![/\\])/.test(u) ? url.trim() : undefined;
}
