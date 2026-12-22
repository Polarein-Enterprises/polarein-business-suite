/*
 * GET /api/connections/google: a signed-in person connects their own Google account (Calendar events, to create Meet
 * links). Authorization code + PKCE + state in a short httpOnly cookie, as sign-in does. Needs the admin's OAuth client
 * (Settings ▸ Keys & connections). ?return=/path comes back there afterwards (same-site paths only).
 */
import { NextResponse } from "next/server";
import { pkceChallenge } from "@/lib/auth";
import { CONNECT_SCOPES, DRIVE_FULL_SCOPE, DRIVE_READ_SCOPE, isScopeSet, SCOPE_SETS } from "@/lib/google-scopes";
import { db, schema } from "@/server/db";
import { and, eq } from "drizzle-orm";
import { getCredential } from "@/server/integrations";
import { beginOAuth, googleRedirectUri, safeReturn } from "@/server/connections";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const back = safeReturn(url.searchParams.get("return"));
  const cred = await getCredential(user.workspaceId, "google");
  if (!cred) return NextResponse.redirect(new URL(`${back}${back.includes("?") ? "&" : "?"}connect=no-key`, url.origin));
  // The browser names a set; the server decides the scopes. `connect` includes full Drive (22 Dec); drive_view / drive_save remain as upgrade paths for people connected before.
  const asked = url.searchParams.get("set");
  const set = isScopeSet(asked) ? asked : "connect";
  const uc = schema.userConnections;
  const [mine] = await db.select({ status: uc.status, scopes: uc.scopes }).from(uc).where(and(eq(uc.userId, user.id), eq(uc.provider, "google")));
  const had = (mine?.scopes ?? []).filter((x) => x === DRIVE_READ_SCOPE || x === DRIVE_FULL_SCOPE); // a reconnect keeps the Drive access they had
  const scopes = set === "connect" ? [...CONNECT_SCOPES, ...(mine ? had : [])] : mine?.status === "connected" ? ["openid", "email", ...SCOPE_SETS[set]] : [...CONNECT_SCOPES, ...SCOPE_SETS[set]];
  const { state, verifier } = await beginOAuth("pbs_conn", "/api/connections/google/callback", user.id, back);
  const q = new URLSearchParams({
    client_id: cred.values.clientId,
    redirect_uri: googleRedirectUri(url.origin),
    response_type: "code",
    scope: [...new Set(scopes)].join(" "),
    include_granted_scopes: "true",
    state,
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
  });
  return NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
}
