const LOOPBACK = new Set(["localhost", "127.0.0.1"]);

export type RedirectCheck = { ok: true; uri: string } | { ok: false; reason: string };

/** Rules for a registrable redirect URI: https, or http on localhost/127.0.0.1 only; no fragment, userinfo or wildcard. */
export function checkRedirectUri(raw: unknown): RedirectCheck {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return { ok: false, reason: "invalid" };
  if (/[\s\x00-\x1f\x7f\\*]/.test(raw) || raw.includes("#")) return { ok: false, reason: "invalid" };
  let u: URL;
  try { u = new URL(raw); } catch { return { ok: false, reason: "invalid" }; }
  if (u.username || u.password || u.hash) return { ok: false, reason: "invalid" };
  if (u.protocol === "https:") { /* ok */ }
  else if (u.protocol === "http:" && LOOPBACK.has(u.hostname)) { /* native app on this machine */ }
  else return { ok: false, reason: "scheme" };
  if (!raw.startsWith(`${u.protocol}//${u.host}`)) return { ok: false, reason: "invalid" }; // no odd host spellings (127.1, :443, case)
  if (!u.hostname) return { ok: false, reason: "invalid" };
  return { ok: true, uri: raw };
}

/** Exact string match against the registered list. No normalisation, no prefix or host matching. */
export const redirectMatches = (registered: readonly string[], requested: unknown): boolean =>
  typeof requested === "string" && registered.some((r) => r === requested);

/** Registration: 1 to 5 valid, distinct URIs. */
export function checkRedirectList(list: unknown): { ok: true; uris: string[] } | { ok: false; reason: string } {
  if (!Array.isArray(list) || list.length < 1 || list.length > 5) return { ok: false, reason: "count" };
  const uris: string[] = [];
  for (const r of list) {
    const c = checkRedirectUri(r);
    if (!c.ok) return { ok: false, reason: c.reason };
    if (!uris.includes(c.uri)) uris.push(c.uri);
  }
  return { ok: true, uris };
}
