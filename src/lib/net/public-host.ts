/*
 * Pure outbound-address checks (7.7 SN-6, SN-17 design). No I/O: classify an IP as public or not, and apply the URL rules for
 * anything PBS will call on someone else's behalf (push endpoints, webhooks). Used with `pinned-request.ts`, which resolves the
 * name once and re-checks every address it connects to.
 */
import { isIPv4, isIPv6 } from "node:net";

/** inet_aton forms: 1 to 4 parts, each decimal, 0octal or 0xhex ("2130706433", "0x7f.1", "0177.0.0.1"). */
function parseIPv4Loose(s: string): number | null {
  const parts = s.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    let n: number;
    if (/^0x[0-9a-f]+$/i.test(p)) n = parseInt(p.slice(2), 16);
    else if (/^0[0-7]+$/.test(p)) n = parseInt(p, 8);
    else if (/^(0|[1-9][0-9]*)$/.test(p)) n = parseInt(p, 10);
    else return null;
    if (!Number.isFinite(n)) return null;
    nums.push(n);
  }
  const last = nums.pop()!;
  if (nums.some((n) => n > 255) || last >= 256 ** (4 - nums.length)) return null;
  let v = last;
  nums.forEach((n, i) => (v += n * 256 ** (3 - i)));
  return v;
}

const V4_BLOCKED: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
].map(([a, b]) => [a as string, b as number]);
const V4_NUM = V4_BLOCKED.map(([a, bits]) => [parseIPv4Loose(a)!, bits] as const);

function v4Public(n: number): boolean {
  return !V4_NUM.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
}

/** IPv6 text to eight 16-bit groups (handles "::" and a trailing dotted quad), or null. */
function parseIPv6(s: string): number[] | null {
  if (!isIPv6(s) || s.includes("%")) return null;
  let head = s;
  const tail4 = /:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail4) {
    const v = parseIPv4Loose(tail4[1]);
    if (v === null) return null;
    head = s.slice(0, tail4.index) + `:${(v >>> 16).toString(16)}:${(v & 0xffff).toString(16)}`;
  }
  const [a, b] = head.split("::");
  const left = a ? a.split(":") : [];
  const right = b === undefined ? [] : b ? b.split(":") : [];
  const fill = b === undefined ? 0 : 8 - left.length - right.length;
  if (fill < 0 || (b === undefined && left.length !== 8)) return null;
  const g = [...left, ...Array(fill).fill("0"), ...right].map((x) => parseInt(x, 16));
  return g.length === 8 && g.every((x) => x >= 0 && x <= 0xffff) ? g : null;
}

function v6Public(g: number[]): boolean {
  const embedded = (hi: number, lo: number) => v4Public(hi * 65536 + lo);
  // ::, ::1, IPv4-compatible (::/96) and IPv4-mapped (::ffff:0:0/96): judge by the embedded address (compatible is never public).
  if (g.slice(0, 5).every((x) => x === 0)) return g[5] === 0xffff && embedded(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return embedded(g[6], g[7]); // NAT64
  if (g[0] === 0x2002) return embedded(g[1], g[2]); // 6to4
  if ((g[0] & 0xe000) !== 0x2000) return false; // only 2000::/3 is global unicast: drops fc00::/7, fe80::/10, ff00::/8
  if (g[0] === 0x2001 && (g[1] < 0x200 || g[1] === 0xdb8)) return false; // 2001::/23 (Teredo, benchmarking) and docs
  if (g[0] === 0x3fff && g[1] < 0x1000) return false; // documentation
  return true;
}

/** True only for a globally routable address. Anything that does not parse as an address is false. */
export function isPublicIp(ip: string): boolean {
  const s = ip.trim().replace(/^\[|\]$/g, "");
  if (s.includes(":")) {
    const g = parseIPv6(s);
    return g !== null && v6Public(g);
  }
  const n = parseIPv4Loose(s);
  return n !== null && v4Public(n);
}

export type UrlCheck = { ok: true; url: URL; hostname: string } | { ok: false; reason: string };

/** https only, no credentials, default port, a real public name or a public IP literal. `new URL` already turns punycode and
 *  decimal/octal/hex IPv4 into their canonical form, so the checks run on what will really be connected to. */
export function checkPublicUrl(raw: string): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "not a valid URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "https only" };
  if (url.username || url.password) return { ok: false, reason: "no credentials in the URL" };
  if (url.port && url.port !== "443") return { ok: false, reason: "default port only" };
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!hostname) return { ok: false, reason: "no host" };
  if (hostname.includes(":") || isIPv4(hostname) || parseIPv4Loose(hostname) !== null) {
    return isPublicIp(hostname) ? { ok: true, url, hostname } : { ok: false, reason: "private or reserved address" };
  }
  if (!hostname.includes(".") || /(^|\.)(localhost|local|internal|localdomain|lan|home|corp|test|invalid)$/.test(hostname) || /^[0-9]+$/.test(hostname.split(".").pop()!)) {
    return { ok: false, reason: "not a public host name" };
  }
  return { ok: true, url, hostname };
}

/** The known Web Push services. Exact names or a dot-bounded suffix, so `fcm.googleapis.com.evil.test` fails. */
const PUSH_EXACT = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
const PUSH_SUFFIX = [".push.apple.com", ".notify.windows.com"];
export function isPushHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return PUSH_EXACT.has(h) || PUSH_SUFFIX.some((s) => h.endsWith(s) && h.length > s.length);
}

/** A push subscription endpoint: the public-URL rules plus the allowlist. */
export function checkPushEndpoint(raw: string): UrlCheck {
  const r = checkPublicUrl(raw);
  if (!r.ok) return r;
  return isPushHost(r.hostname) ? r : { ok: false, reason: "not a known push service" };
}
