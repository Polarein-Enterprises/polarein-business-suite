/*
 * GET /api/connectors/github/callback (7.9 AU-8): checks the state and that the person is still an owner or admin. The
 * installation_id in the address is trusted only after the person's own GitHub sign-in lists it (saveGithubInstall).
 */
import { NextResponse } from "next/server";
import { resolveAppOrigin } from "@/lib/app-url";
import { canManageOrg } from "@/lib/org";
import { finishOAuth } from "@/server/connections";
import { saveGithubInstall } from "@/server/connectors/github";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const origin = resolveAppOrigin(url.host) ?? url.origin;
  const { verifier } = await finishOAuth("pbs_conn_github", "/api/connectors/github/callback", user.id, url.searchParams.get("state"));
  const to = (r: string) => NextResponse.redirect(new URL(`/settings/organisation/connectors?connect=${r}`, origin));
  if (!canManageOrg(user.role)) return to("forbidden");
  const code = url.searchParams.get("code");
  const installationId = url.searchParams.get("installation_id");
  if (!code || !installationId || !verifier) return to("failed");
  const result = await saveGithubInstall({ id: user.id, workspaceId: user.workspaceId }, { code, installationId, redirectUri: `${origin}/api/connectors/github/callback` });
  return to(result === "ok" ? "github" : result);
}
