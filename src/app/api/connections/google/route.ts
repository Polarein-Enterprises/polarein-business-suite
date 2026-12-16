/*
 * GET /api/connections/google: a signed-in person connects their own Google account (Calendar events, to create Meet
 * links). Authorization code + PKCE + state in a short httpOnly cookie, as sign-in does. Needs the admin's OAuth client
 * (Settings ▸ Keys & connections). ?return=/path comes back there afterwards (same-site paths only).
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { newToken, pkceChallenge } from "@/lib/auth";
import { GOOGLE_SCOPES } from "@/server/meetings/platforms";
import { getCredential } from "@/server/integrations";
import { googleRedirectUri, safeReturn } from "@/server/connections";
import { cookieOptions } from "@/server/auth";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const back = safeReturn(url.searchParams.get("return"));
  const cred = await getCredential(user.workspaceId, "google");
  if (!cred) return NextResponse.redirect(new URL(`${back}${back.includes("?") ? "&" : "?"}connect=no-key`, url.origin));
  const state = newToken();
  const verifier = newToken();
  (await cookies()).set("pbs_conn", `${state}.${verifier}.${encodeURIComponent(back)}`, { ...cookieOptions(600), path: "/api/connections/google/callback" });
  const q = new URLSearchParams({
    client_id: cred.values.clientId,
    redirect_uri: googleRedirectUri(url.origin),
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
  });
  return NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
}
