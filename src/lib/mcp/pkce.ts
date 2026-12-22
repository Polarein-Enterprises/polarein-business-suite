import { createHash } from "node:crypto";
import { safeEqual } from "../api/token";

const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/; // RFC 7636 §4.1
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/; // base64url of SHA-256, no padding

export const isValidChallenge = (c: unknown): c is string => typeof c === "string" && CHALLENGE.test(c);

export const s256 = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");

/** S256 only. `plain` (or anything else, or no method) is refused. Constant-time compare. */
export function verifyPkce(verifier: unknown, challenge: unknown, method: unknown): boolean {
  if (method !== "S256") return false;
  if (typeof verifier !== "string" || !VERIFIER.test(verifier)) return false;
  if (!isValidChallenge(challenge)) return false;
  return safeEqual(s256(verifier), challenge);
}
