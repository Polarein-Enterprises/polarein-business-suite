/* Helpers shared by the /api/connections routes and the Keys screen: return paths, the redirect addresses to register, and the OAuth state cookie. */
import { createHmac } from "node:crypto";
import { cookies } from "next/headers";
import { newToken, safeEqual } from "@/lib/auth";
import { cookieOptions } from "./auth";
import { resolveAppOrigin } from "@/lib/app-url";
import { assertStrongSecret } from "@/lib/secret-check";

/** Redirect addresses must not follow the request's Host header: APP_URL, else (development only) a local request origin. */
function redirectBase(requestOrigin: string) {
  const base = resolveAppOrigin(new URL(requestOrigin).host);
  if (!base) throw new Error("Set APP_URL so PBS knows its own address for the sign-in redirect.");
  return base;
}
export const safeReturn = (r: string | null | undefined) => (r && /^\/(?!\/)[^\s\\]*$/.test(r) ? r : "/meetings");
export const googleRedirectUri = (origin: string) => `${redirectBase(origin)}/api/connections/google/callback`;
export const microsoftRedirectUri = (origin: string) => `${redirectBase(origin)}/api/connections/microsoft/callback`;

/** The email in an id_token received straight from Microsoft's token endpoint over TLS (no signature check needed there); the audience must be our client. */
export function idTokenEmail(idToken: string | undefined, clientId: string): string | null {
  try {
    const c = JSON.parse(Buffer.from(idToken?.split(".")[1] ?? "", "base64url").toString()) as { aud?: string; email?: string; preferred_username?: string };
    const e = c.email ?? c.preferred_username;
    return c.aud === clientId && e && /^[^\s@]+@[^\s@]+$/.test(e) ? e.toLowerCase() : null;
  } catch {
    return null;
  }
}
export const webexRedirectUri = (origin: string) => `${redirectBase(origin)}/api/connections/webex/callback`;

/** Binds the OAuth state to the person who started the flow, so a callback opened by someone else (a planted cookie, a forwarded link) is refused. */
const stateMac = (state: string, userId: string) => createHmac("sha256", assertStrongSecret("APP_SECRET", process.env.APP_SECRET)).update(`oauth-state:${state}:${userId}`).digest("base64url");

/** Starts a connect flow: sets the short httpOnly cookie `state.verifier.mac.back` for the callback and returns the state and PKCE verifier to send to the provider. */
export async function beginOAuth(cookie: string, callbackPath: string, userId: string, back: string) {
  const state = newToken();
  const verifier = newToken();
  (await cookies()).set(cookie, `${state}.${verifier}.${stateMac(state, userId)}.${encodeURIComponent(back)}`, { ...cookieOptions(600), path: callbackPath });
  return { state, verifier };
}

/** Ends a connect flow: reads and clears the cookie; `verifier` is set only when the returned state matches and belongs to this person. */
export async function finishOAuth(cookie: string, callbackPath: string, userId: string, returnedState: string | null) {
  const jar = await cookies();
  const [state, verifier, mac, ...rest] = (jar.get(cookie)?.value ?? "").split(".");
  jar.delete({ name: cookie, path: callbackPath });
  const back = safeReturn(rest.length ? decodeURIComponent(rest.join(".")) : null);
  const ok = Boolean(state && verifier && mac && returnedState && safeEqual(state, returnedState) && safeEqual(mac, stateMac(state, userId)));
  return { back, verifier: ok ? verifier : null };
}
