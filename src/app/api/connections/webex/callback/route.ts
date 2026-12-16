/* GET /api/connections/webex/callback: swaps the code (with the PKCE verifier) for tokens and stores them sealed for this person. */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/auth";
import { safeReturn, webexRedirectUri } from "@/server/connections";
import { db, schema } from "@/server/db";
import { ENDPOINTS, getCredential } from "@/server/integrations";
import { WEBEX_SCOPES } from "@/server/meetings/platforms";
import { seal } from "@/server/secret-box";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const jar = await cookies();
  const [state, verifier, ...rest] = (jar.get("pbs_conn_webex")?.value ?? "").split(".");
  const rawBack = rest.join(".");
  jar.delete({ name: "pbs_conn_webex", path: "/api/connections/webex/callback" });
  const back = safeReturn(rawBack ? decodeURIComponent(rawBack) : null);
  const to = (r: string) => NextResponse.redirect(new URL(`${back}${back.includes("?") ? "&" : "?"}connect=${r}`, url.origin));
  const user = await getCurrentUser();
  const cred = await getCredential(user.workspaceId, "webex");
  const code = url.searchParams.get("code");
  if (url.searchParams.has("error") || !cred || !code || !state || !verifier || !safeEqual(state, url.searchParams.get("state") ?? "")) return to("failed-webex");
  try {
    const res = await fetch(ENDPOINTS.webexToken, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: cred.values.clientId, client_secret: cred.values.clientSecret, code, redirect_uri: webexRedirectUri(url.origin), code_verifier: verifier }),
      signal: AbortSignal.timeout(15_000),
    });
    const t = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!res.ok || !t.access_token || !t.refresh_token) return to("failed-webex");
    const me = await fetch(ENDPOINTS.webexMe, { headers: { authorization: `Bearer ${t.access_token}` }, signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? (r.json() as Promise<{ emails?: string[] }>) : null)).catch(() => null);
    const v = { workspaceId: user.workspaceId, userId: user.id, provider: "webex" as const, accountEmail: me?.emails?.[0]?.toLowerCase() ?? null, scopes: WEBEX_SCOPES, accessSealed: seal(t.access_token), refreshSealed: seal(t.refresh_token), expiresAt: new Date(Date.now() + (t.expires_in ?? 3600) * 1000), status: "connected" as const, lastError: null, connectedAt: new Date(), updatedAt: new Date() };
    await db.insert(schema.userConnections).values(v).onConflictDoUpdate({ target: [schema.userConnections.userId, schema.userConnections.provider], set: v });
    return to("webex");
  } catch {
    return to("failed-webex");
  }
}
