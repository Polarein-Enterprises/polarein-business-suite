/* GET /api/connections/microsoft/callback: swaps the code (with the PKCE verifier) for tokens and stores them sealed for this person. */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/auth";
import { idTokenEmail, microsoftRedirectUri, safeReturn } from "@/server/connections";
import { db, schema } from "@/server/db";
import { ENDPOINTS, getCredential } from "@/server/integrations";
import { MS_SCOPES } from "@/server/meetings/platforms";
import { seal } from "@/server/secret-box";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const jar = await cookies();
  const [state, verifier, ...rest] = (jar.get("pbs_conn_ms")?.value ?? "").split(".");
  const rawBack = rest.join(".");
  jar.delete({ name: "pbs_conn_ms", path: "/api/connections/microsoft/callback" });
  const back = safeReturn(rawBack ? decodeURIComponent(rawBack) : null);
  const to = (r: string) => NextResponse.redirect(new URL(`${back}${back.includes("?") ? "&" : "?"}connect=${r}`, url.origin));
  const user = await getCurrentUser();
  const cred = await getCredential(user.workspaceId, "microsoft");
  const code = url.searchParams.get("code");
  if (url.searchParams.has("error") || !cred || !code || !state || !verifier || !safeEqual(state, url.searchParams.get("state") ?? "")) return to("failed-microsoft");
  try {
    const res = await fetch(ENDPOINTS.msToken(cred.values.tenantId), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: cred.values.clientId, client_secret: cred.values.clientSecret, redirect_uri: microsoftRedirectUri(url.origin), grant_type: "authorization_code", code_verifier: verifier, scope: MS_SCOPES.join(" ") }),
      signal: AbortSignal.timeout(15_000),
    });
    const t = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };
    if (!res.ok || !t.access_token || !t.refresh_token) return to("failed-microsoft");
    const v = { workspaceId: user.workspaceId, userId: user.id, provider: "microsoft" as const, accountEmail: idTokenEmail(t.id_token, cred.values.clientId), scopes: (t.scope ?? "").split(" ").filter(Boolean), accessSealed: seal(t.access_token), refreshSealed: seal(t.refresh_token), expiresAt: new Date(Date.now() + (t.expires_in ?? 3600) * 1000), status: "connected" as const, lastError: null, connectedAt: new Date(), updatedAt: new Date() };
    await db.insert(schema.userConnections).values(v).onConflictDoUpdate({ target: [schema.userConnections.userId, schema.userConnections.provider], set: v });
    return to("microsoft");
  } catch {
    return to("failed-microsoft");
  }
}
