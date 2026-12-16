/*
 * GET /api/connections/microsoft: a signed-in person connects their own Microsoft account so Teams meetings are created as them
 * (delegated OnlineMeetings.ReadWrite; no application access policy needed). Same flow as the Google route: code + PKCE + state
 * in a short httpOnly cookie. Needs the admin's Entra app (Settings ▸ Keys & connections); without it this only redirects back
 * with connect=no-key. ?return=/path comes back there afterwards (same-site paths only).
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { newToken, pkceChallenge } from "@/lib/auth";
import { MS_SCOPES } from "@/server/meetings/platforms";
import { getCredential } from "@/server/integrations";
import { microsoftRedirectUri, safeReturn } from "@/server/connections";
import { cookieOptions } from "@/server/auth";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const back = safeReturn(url.searchParams.get("return"));
  const cred = await getCredential(user.workspaceId, "microsoft");
  if (!cred) return NextResponse.redirect(new URL(`${back}${back.includes("?") ? "&" : "?"}connect=no-key-microsoft`, url.origin));
  const state = newToken();
  const verifier = newToken();
  (await cookies()).set("pbs_conn_ms", `${state}.${verifier}.${encodeURIComponent(back)}`, { ...cookieOptions(600), path: "/api/connections/microsoft/callback" });
  const q = new URLSearchParams({
    client_id: cred.values.clientId,
    redirect_uri: microsoftRedirectUri(url.origin),
    response_type: "code",
    response_mode: "query",
    scope: MS_SCOPES.join(" "),
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return NextResponse.redirect(`https://login.microsoftonline.com/${encodeURIComponent(cred.values.tenantId)}/oauth2/v2.0/authorize?${q}`);
}
