/*
 * SSRF guard for server-side fetches of user links (the bookmark unfurl, src/server/unfurl.ts).
 * Pure checks only; the fetcher runs them on every hop and on the address it actually connects to.
 */
import { isIP } from "node:net";

/** Parses a dotted IPv4 address into 4 numbers, or null. */
function v4(ip: string): number[] | null {
  const p = ip.split(".");
  if (p.length !== 4) return null;
  const n = p.map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : NaN));
  return n.every((x) => x >= 0 && x <= 255) ? n : null;
}

/** Expands an IPv6 address into 8 16-bit groups (handles "::" and a dotted IPv4 tail), or null. */
function v6(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const q = v4(tail[1]);
    if (!q) return null;
    s = s.slice(0, -tail[1].length) + `${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const grp = (h: string) => (h ? h.split(":") : []);
  const head = grp(halves[0]), back = halves.length === 2 ? grp(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - back.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill("0"), ...back];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

function privateV4([a, b]: number[]): boolean {
  return (
    a === 0 || // "this" network, 0.0.0.0
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // 192.0.0.0/24 protocol assignments, 192.0.2.0/24 docs
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51) || (a === 203 && b === 0) || // documentation ranges (over-blocks a little, fine)
    a >= 224 // multicast, reserved, broadcast
  );
}

/** True for any address a server-side fetch must not reach: loopback, private, link-local, CGNAT, multicast, reserved. Unparseable counts as private. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip.replace(/^\[|\]$/g, "").split("%")[0]);
  if (kind === 4) return privateV4(v4(ip)!);
  if (kind !== 6) return true;
  const g = v6(ip);
  if (!g) return true;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  // Local NAT64 (64:ff9b:1::/48, RFC 8215) and IPv4-translated (::ffff:0:a.b.c.d) lead wherever the local translator says.
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true;
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true;
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), NAT64 (64:ff9b::/96): judge the embedded IPv4.
  const embedded = (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) || (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0));
  if (embedded) return privateV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
  if (g[0] === 0x2002) return privateV4([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]); // 6to4
  return (
    (g[0] & 0xfe00) === 0xfc00 || // unique local fc00::/7
    (g[0] & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (g[0] & 0xffc0) === 0xfec0 || // site-local (deprecated)
    (g[0] & 0xff00) === 0xff00 || // multicast
    (g[0] === 0x2001 && g[1] === 0x0db8) || // documentation
    (g[0] === 0x2001 && g[1] < 0x200) // Teredo and other IETF protocol assignments
  );
}

/**
 * Checks a URL before fetching it: http(s), default ports only, no credentials, and an IP literal host
 * must be public. Returns the parsed URL or a reason. Hostnames are checked again after DNS lookup.
 */
export function checkFetchUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "Not a valid link." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "Only http and https links." };
  if (url.username || url.password) return { ok: false, reason: "Links with passwords aren't fetched." };
  if (url.port && url.port !== "80" && url.port !== "443") return { ok: false, reason: "Only standard ports." };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return { ok: false, reason: "Private address." };
  if (isIP(host) && isPrivateAddress(host)) return { ok: false, reason: "Private address." };
  return { ok: true, url };
}

/** A cover image link: https only (no mixed content, no downgrade), then the same checks as any fetch. */
export function checkCoverLink(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  const checked = checkFetchUrl(raw.trim());
  if (checked.ok && checked.url.protocol !== "https:") return { ok: false, reason: "Use an https link." };
  return checked;
}
