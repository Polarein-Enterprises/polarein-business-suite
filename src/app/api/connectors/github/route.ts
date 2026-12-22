/*
 * GET /api/connectors/github (7.9 AU-8): an owner or admin installs the GitHub App for their GitHub account. State in a short
 * httpOnly cookie bound to the person (beginOAuth). The app's keys are the server's (.env GITHUB_APP_*).
 */
import { NextResponse } from "next/server";
import { resolveAppOrigin } from "@/lib/app-url";
import { canManageOrg } from "@/lib/org";
import { beginOAuth } from "@/server/connections";
import { CONNECTORS } from "@/server/connectors/registry";
import { getCurrentUser } from "@/server/session";

const BACK = "/settings/organisation/connectors";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const origin = resolveAppOrigin(url.host) ?? url.origin;
  const to = (r: string) => NextResponse.redirect(new URL(`${BACK}?connect=${r}`, origin));
  if (!canManageOrg(user.role)) return to("forbidden");
  if (!CONNECTORS.github.configured() || !resolveAppOrigin(url.host)) return to("no-key");
  const { state } = await beginOAuth("pbs_conn_github", "/api/connectors/github/callback", user.id, BACK);
  return NextResponse.redirect(`https://github.com/apps/${encodeURIComponent(process.env.GITHUB_APP_SLUG!)}/installations/new?state=${encodeURIComponent(state)}`);
}
