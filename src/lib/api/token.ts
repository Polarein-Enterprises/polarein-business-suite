import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Token = "plb_" + 43 base64url chars (32 random bytes = 256 bits). Only the SHA-256 hash and
// the 8-char prefix are ever stored; the plaintext is shown once.
export const API_TOKEN_PREFIX = "plb_";
export const MCP_TOKEN_PREFIX = "plm_";
const BODY = /^[A-Za-z0-9_-]{43}$/;

export function generateToken(prefix: string = API_TOKEN_PREFIX): { token: string; hash: string; prefix8: string } {
  const token = prefix + randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token), prefix8: tokenPrefix8(token) };
}

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** First 8 characters after the `plb_` marker, for recognising a token in a list. */
export const tokenPrefix8 = (token: string): string => token.slice(token.indexOf("_") + 1).slice(0, 8);

/** Pulls the token out of an `Authorization` header. Null for anything that isn't exactly `Bearer plb_<43>`. */
export function parseBearer(header: string | null | undefined, prefix: string = API_TOKEN_PREFIX): string | null {
  if (!header || header.length > 200) return null;
  const m = /^Bearer ([^\s]+)$/.exec(header);
  const t = m?.[1];
  if (!t || !t.startsWith(prefix) || !BODY.test(t.slice(prefix.length))) return null;
  return t;
}

/** Constant-time comparison of two hex hashes (or any two strings of the same encoding). */
export function safeEqual(a: string, b: string): boolean {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y) && a.length === b.length;
}
