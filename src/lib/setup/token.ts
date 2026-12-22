/*
 * 7.8 GP-3: the one-time setup token, its failure lock and the wizard cookie. No DB; the caller passes the
 * clock, and must read the row and write `patch` in one transaction with the row locked (select for update),
 * or parallel guesses would slip past the count. Server-side only in practice (node:crypto), like lib/auth.
 */
import { createHmac } from "node:crypto";
import { hashToken, isToken, newToken, safeEqual } from "../auth";

export const TOKEN_MAX_FAILURES = 10;
export const TOKEN_LOCK_MS = 15 * 60_000;
export const SETUP_COOKIE_MS = 60 * 60_000;

/** 256 random bits. Print `token` once; store only `hash`. */
export function newSetupToken(): { token: string; hash: string } {
  const token = newToken();
  return { token, hash: hashToken(token) };
}

export type SetupTokenState = {
  status: "not_started" | "in_progress" | "workspace_created" | "complete";
  setupTokenHash: string | null;
  tokenFailures: number;
  lockedUntil: Date | null;
};
export type SetupTokenPatch = { tokenFailures: number; lockedUntil: Date | null };
export type SetupTokenResult =
  | { ok: true; patch: SetupTokenPatch }
  | { ok: false; reason: "unavailable" }
  | { ok: false; reason: "locked"; retryAt: Date }
  | { ok: false; reason: "wrong"; patch: SetupTokenPatch };

/**
 * 10 wrong tries in a row lock for 15 minutes; while locked wrong ones are refused and not counted. The right token
 * always works, so a stranger's junk tries can't keep the installer out (256 bits: nothing to guess).
 * After the lock the count starts again. A wrong result must be saved (`patch`) even though it failed.
 */
export function checkSetupToken(state: SetupTokenState, input: unknown, now: Date): SetupTokenResult {
  if (state.status === "complete" || !state.setupTokenHash) return { ok: false, reason: "unavailable" };
  const token = typeof input === "string" && input.length <= 200 ? input.trim() : "";
  if (isToken(token) && safeEqual(hashToken(token), state.setupTokenHash)) return { ok: true, patch: { tokenFailures: 0, lockedUntil: null } };
  if (state.lockedUntil && state.lockedUntil > now) return { ok: false, reason: "locked", retryAt: state.lockedUntil };
  const failures = (state.lockedUntil ? 0 : state.tokenFailures) + 1;
  const lockedUntil = failures >= TOKEN_MAX_FAILURES ? new Date(now.getTime() + TOKEN_LOCK_MS) : null;
  return { ok: false, reason: "wrong", patch: { tokenFailures: failures, lockedUntil } };
}

// Bound to the token hash, so printing a new token (or finishing setup) ends every older cookie.
const cookieMac = (secret: string, expires: number, tokenHash: string) =>
  createHmac("sha256", secret).update(`setup-cookie:${expires}:${tokenHash}`).digest("base64url");

/** Value of the 60-minute wizard cookie (set it httpOnly, SameSite=Lax). Sign again on each step to renew. */
export function signSetupCookie(secret: string, tokenHash: string, now: Date): string {
  if (!secret || !tokenHash) throw new Error("setup cookie needs a secret and a token hash");
  const expires = now.getTime() + SETUP_COOKIE_MS;
  return `${expires}.${cookieMac(secret, expires, tokenHash)}`;
}

export function verifySetupCookie(secret: string, cookie: string | null | undefined, tokenHash: string | null, now: Date): boolean {
  if (!secret || !tokenHash || !cookie || cookie.length > 100) return false;
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(cookie);
  if (!m) return false;
  const expires = Number(m[1]);
  return safeEqual(m[2], cookieMac(secret, expires, tokenHash)) && expires > now.getTime();
}
