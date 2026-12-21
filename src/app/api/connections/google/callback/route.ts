/* GET /api/connections/google/callback: swaps the code (with the PKCE verifier) for tokens and stores them sealed for this person. */
import { NextResponse } from "next/server";
import { finishOAuth, googleRedirectUri } from "@/server/connections";
import { db, schema } from "@/server/db";
import { getCredential } from "@/server/integrations";
import { seal } from "@/server/secret-box";
import { getCurrentUser } from "@/server/session";


export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const { back, verifier } = await finishOAuth("pbs_conn", "/api/connections/google/callback", user.id, url.searchParams.get("state"));
  const to = (r: string) => NextResponse.redirect(new URL(`${back}${back.includes("?") ? "&" : "?"}connect=${r}`, url.origin));
  const cred = await getCredential(user.workspaceId, "google");
  const code = url.searchParams.get("code");
  if (url.searchParams.has("error") || !cred || !code || !verifier) return to("failed");
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: cred.values.clientId, client_secret: cred.values.clientSecret, redirect_uri: googleRedirectUri(url.origin), grant_type: "authorization_code", code_verifier: verifier }),
      signal: AbortSignal.timeout(15_000),
    });
    const t = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };
    if (!res.ok || !t.access_token || !t.refresh_token) return to("failed");
    let email: string | null = null;
    let sub: string | null = null;
    if (t.id_token) {
      const info = await fetch(`https://oauth2.googleapis.com/tokeninfo?${new URLSearchParams({ id_token: t.id_token })}`, { signal: AbortSignal.timeout(10_000) });
      const c = info.ok ? ((await info.json()) as { email?: string; aud?: string; sub?: string }) : null;
      if (c?.aud === cred.values.clientId && c.email) email = c.email.toLowerCase();
      if (c?.aud === cred.values.clientId && c.sub) sub = c.sub;
    }
    const v = { workspaceId: user.workspaceId, userId: user.id, provider: "google" as const, accountEmail: email, scopes: (t.scope ?? "").split(" ").filter(Boolean), accessSealed: seal(t.access_token), refreshSealed: seal(t.refresh_token), expiresAt: new Date(Date.now() + (t.expires_in ?? 3600) * 1000), status: "connected" as const, lastError: null, lastErrorCode: null, lastErrorAt: null, reconnectNotifiedAt: null, revokedAt: null, lastUsedAt: new Date(), ...(sub ? { googleSub: sub } : {}), connectedAt: new Date(), updatedAt: new Date() };
    await db.insert(schema.userConnections).values(v).onConflictDoUpdate({ target: [schema.userConnections.userId, schema.userConnections.provider], set: v });
    return to("google");
  } catch {
    return to("failed");
  }
}
