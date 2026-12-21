/*
 * The address links in emails point to. APP_URL decides it. A forged Host header must never pick the domain of a
 * sign-in or share link, so only a development server without APP_URL may fall back to the request's host, and
 * then only for localhost or a private LAN address (opening PBS from a phone on the office network).
 * No "server-only" import: the node:tests load it; the request-reading wrapper is src/server/app-url.ts.
 */
import { isIP } from "node:net";

const privateV4 = (ip: string) => {
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
};

/** True for localhost, loopback and private-range addresses (no public hostnames: a name can point anywhere). */
export function isLocalHostname(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost") return true;
  const kind = isIP(h);
  if (kind === 4) return privateV4(h);
  if (kind === 6) return h === "::1" || /^f[cd]/.test(h) || /^fe80:/.test(h);
  return false;
}

/** The origin (no trailing slash) for links, or null when it can't be known safely. `host` is the request's Host header. */
export function resolveAppOrigin(host: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  if (env.APP_URL) return env.APP_URL.replace(/\/+$/, "");
  if (env.NODE_ENV === "production" || !host) return null;
  try {
    const u = new URL(`http://${host}`);
    if (u.username || u.password || u.pathname !== "/" || !isLocalHostname(u.hostname)) return null;
    return `http://${u.host}`;
  } catch {
    return null;
  }
}
