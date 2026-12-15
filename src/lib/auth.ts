/*
 * 7.0/7.6 sign-in: pure helpers (no DB, no "server-only", so node:test loads them). src/server/auth.ts uses them.
 * Tokens are 256 random bits, base64url; only their SHA-256 is stored.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "pbs_session";
export const WORKSPACE_COOKIE = "pbs_ws";
export const SESSION_DAYS = 30;
export const MAGIC_LINK_MINUTES = 15;

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const isToken = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9_-]{43}$/.test(s);

/** Constant-time string compare (false on any length mismatch). */
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const normalizeEmail = (s: string) => s.trim().toLowerCase();

/** The workspace row to act as: the one the pbs_ws cookie names if it's one of this email's, else the first. */
export function pickWorkspace<T extends { workspaceId: string }>(rows: T[], wanted: string | undefined | null): T | null {
  return rows.find((r) => r.workspaceId === wanted) ?? rows[0] ?? null;
}

/** PKCE S256 challenge for a code verifier (RFC 7636). */
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export type GoogleConfig = { clientId: string; clientSecret: string; appUrl: string };
export function googleConfig(env: Record<string, string | undefined> = process.env): GoogleConfig | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, APP_URL } = env;
  if (!clientId || !clientSecret || !APP_URL) return null;
  return { clientId, clientSecret, appUrl: APP_URL.replace(/\/+$/, "") };
}
export const googleRedirectUri = (c: GoogleConfig) => `${c.appUrl}/api/auth/google/callback`;

export function googleAuthUrl(c: GoogleConfig, state: string, verifier: string) {
  const q = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: googleRedirectUri(c),
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

/** The verified email from Google's tokeninfo answer for an ID token, or null if any check fails. */
export function checkGoogleClaims(claims: Record<string, unknown>, clientId: string, now = Date.now()): string | null {
  if (claims.aud !== clientId) return null;
  if (claims.iss !== "accounts.google.com" && claims.iss !== "https://accounts.google.com") return null;
  if (claims.email_verified !== true && claims.email_verified !== "true") return null;
  if (!(Number(claims.exp) * 1000 > now)) return null;
  return typeof claims.email === "string" && claims.email.includes("@") ? normalizeEmail(claims.email) : null;
}
