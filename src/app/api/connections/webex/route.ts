/*
 * GET /api/connections/webex: a signed-in person connects their own Webex account so meetings are created as them
 * (Webex integrations have no organisation-level token). Same flow as the Microsoft route: code + PKCE + state in a short
 * httpOnly cookie. Needs the admin's Webex integration (Settings ▸ Keys & connections). ?return=/path comes back there.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { newToken, pkceChallenge } from "@/lib/auth";
import { WEBEX_SCOPES } from "@/server/meetings/platforms";
import { getCredential } from "@/server/integrations";
import { safeReturn, webexRedirectUri } from "@/server/connections";
import { cookieOptions } from "@/server/auth";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const back = safeReturn(url.searchParams.get("return"));
  const cred = await getCredential(user.workspaceId, "webex");
  if (!cred) return NextResponse.redirect(new URL(`${back}${back.includes("?") ? "&" : "?"}connect=no-key-webex`, url.origin));
  const state = newToken();
  const verifier = newToken();
  (await cookies()).set("pbs_conn_webex", `${state}.${verifier}.${encodeURIComponent(back)}`, { ...cookieOptions(600), path: "/api/connections/webex/callback" });
  const q = new URLSearchParams({ client_id: cred.values.clientId, response_type: "code", redirect_uri: webexRedirectUri(url.origin), scope: WEBEX_SCOPES.join(" "), state, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" });
  return NextResponse.redirect(`https://webexapis.com/v1/authorize?${q}`);
}
