/*
 * Short-lived HMAC-SHA256 tokens for the collab server (server/collab.ts). The Next app signs one per
 * connection after checking access; collab verifies it and makes view and comment connections read-only.
 * Format: base64url(JSON claims) "." base64url(HMAC(secret, first part)). Secret: COLLAB_SECRET.
 * Service tokens (svc set) are for the app's own server-side clients (capture, history restore, comments).
 * No "server-only" import: collab.ts and the node:tests load it.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Level } from "./access";
import { assertStrongSecret, isStrongSecret } from "./secret-check";

export type CollabClaims = { u: string; n: string; p: string; l: Level; exp: number; svc?: string; /** 7.6: the person is a client (phase 8 gives them a derived document). Absent on old tokens = not a client. */ c?: boolean; /** R33-2: the sign-in session it was made for (hashed id), re-checked while the connection is open. */ s?: string };

const mac = (secret: string, body: string) => createHmac("sha256", secret).update(body).digest("base64url");

export function signCollabToken(claims: Omit<CollabClaims, "exp">, secret: string, ttlMs = 2 * 60_000): string {
  assertStrongSecret("COLLAB_SECRET", secret);
  const body = Buffer.from(JSON.stringify({ ...claims, exp: Date.now() + ttlMs })).toString("base64url");
  return `${body}.${mac(secret, body)}`;
}

/** The claims if the token is ours and unexpired, else null. */
export function verifyCollabToken(token: string | null | undefined, secret: string, now = Date.now()): CollabClaims | null {
  if (!isStrongSecret(secret) || !token) return null;
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(mac(secret, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, "base64url").toString()) as CollabClaims;
    return typeof c.exp === "number" && c.exp > now && typeof c.p === "string" && typeof c.l === "string" ? c : null;
  } catch {
    return null;
  }
}

/** A token for the app's own server-side client on one page (full access). */
export const serviceToken = (pageId: string, svc: string) =>
  signCollabToken({ u: "service", n: "PBS", p: pageId, l: "full", svc }, process.env.COLLAB_SECRET ?? "");
