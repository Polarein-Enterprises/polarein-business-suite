/*
 * GET /api/auth/google: starts Google sign-in (OAuth 2.0 authorization code + PKCE + state, 7.0/7.6).
 * state and the PKCE verifier live in a short httpOnly cookie that only the callback path receives.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { googleAuthUrl, googleConfig, newToken } from "@/lib/auth";
import { safeNext } from "@/lib/safe-next";
import { cookieOptions } from "@/server/auth";

export async function GET(request: Request) {
  const c = googleConfig();
  if (!c) redirect("/login?e=google-off");
  const state = newToken();
  const verifier = newToken();
  (await cookies()).set("pbs_oauth", `${state}.${verifier}`, { ...cookieOptions(600), path: "/api/auth/google/callback" });
  const next = safeNext(new URL(request.url).searchParams.get("next"));
  if (next) (await cookies()).set("pbs_oauth_next", next, { ...cookieOptions(600), path: "/api/auth/google/callback" });
  redirect(googleAuthUrl(c, state, verifier));
}
