/*
 * GET /api/auth/google/callback: Google sends the person back here. Checks state (constant time) against the
 * cookie from /api/auth/google, swaps the code (with the PKCE verifier) for an ID token, has Google's tokeninfo
 * verify it, checks aud, iss, email_verified and exp, and signs in only an email that already has a workspace.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { checkGoogleClaims, googleConfig, googleRedirectUri, safeEqual } from "@/lib/auth";
import { safeNext } from "@/lib/safe-next";
import { memberships, startSession } from "@/server/auth";
import { db, schema } from "@/server/db";
import { asSystem } from "@/server/db/tenant";
import { claimFirstAdmin, SETUP_COOKIE } from "@/server/general/setup";
import { joinOpenServer } from "@/server/open-signin";

const { users } = schema;

async function verifiedEmail(url: URL): Promise<string | "no-workspace" | "removed" | "setup-domain" | "setup-taken" | null> {
  const c = googleConfig();
  const jar = await cookies();
  const [state, verifier] = (jar.get("pbs_oauth")?.value ?? "").split(".");
  jar.delete({ name: "pbs_oauth", path: "/api/auth/google/callback" });
  const code = url.searchParams.get("code");
  if (!c || !code || !state || !verifier || !safeEqual(state, url.searchParams.get("state") ?? "")) return null;
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: googleRedirectUri(c), grant_type: "authorization_code", code_verifier: verifier }),
    signal: AbortSignal.timeout(10_000),
  });
  const idToken = tokenRes.ok ? ((await tokenRes.json()) as { id_token?: string }).id_token : undefined;
  if (!idToken) return null;
  const info = await fetch(`https://oauth2.googleapis.com/tokeninfo?${new URLSearchParams({ id_token: idToken })}`, { signal: AbortSignal.timeout(10_000) });
  const claims = info.ok ? ((await info.json()) as Record<string, unknown>) : null;
  const email = claims ? checkGoogleClaims(claims, c.clientId) : null;
  if (!claims || !email) return null;
  // 7.8 GP-3: only a browser holding the setup wizard's cookie on a server being set up can claim the first owner.
  const setup = jar.get(SETUP_COOKIE)?.value;
  if (setup) {
    const r = await claimFirstAdmin({ email, name: claims.name }, setup);
    if (r === "claimed") jar.delete(SETUP_COOKIE);
    else if (r !== "not_setup") return `setup-${r}`;
  }
  if ((await memberships(email)).length) return email;
  // Google has just proved this email is theirs, so it is fine to say why they are out (7.6 AC-15).
  const [gone] = await asSystem(() => db.select({ id: users.id }).from(users).where(and(eq(users.email, email), isNotNull(users.removedAt))).limit(1));
  if (gone) return "removed";
  return (await joinOpenServer({ email, name: claims.name })) ? email : "no-workspace";
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  let email: string | null = null;
  if (!url.searchParams.has("error")) {
    try {
      email = await verifiedEmail(url);
    } catch (e) {
      console.error("[pbs auth] Google sign-in failed:", e instanceof Error ? e.message : e);
    }
  }
  if (email === "setup-domain") redirect("/setup?e=domain");
  if (email === "setup-taken") redirect("/setup?e=taken");
  if (email === "removed") redirect("/login?e=removed");
  if (email === "no-workspace") redirect("/login?e=no-workspace");
  if (!email) redirect("/login?e=google");
  const jar = await cookies();
  const next = safeNext(jar.get("pbs_oauth_next")?.value);
  jar.delete({ name: "pbs_oauth_next", path: "/api/auth/google/callback" });
  await startSession(email);
  redirect(next ?? "/");
}
