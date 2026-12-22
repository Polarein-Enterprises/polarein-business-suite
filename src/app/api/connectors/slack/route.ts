/*
 * GET /api/connectors/slack (7.9 AU-6): an owner or admin adds the Slack app to their Slack workspace. State in a short httpOnly
 * cookie bound to the person (beginOAuth). The app's keys are the server's (.env SLACK_CLIENT_ID and SLACK_CLIENT_SECRET).
 */
import { NextResponse } from "next/server";
import { resolveAppOrigin } from "@/lib/app-url";
import { canManageOrg } from "@/lib/org";
import { beginOAuth } from "@/server/connections";
import { CONNECTORS } from "@/server/connectors/registry";
import { SLACK_SCOPES } from "@/server/connectors/slack";
import { getCurrentUser } from "@/server/session";

const BACK = "/settings/organisation/connectors";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const origin = resolveAppOrigin(url.host) ?? url.origin;
  const to = (r: string) => NextResponse.redirect(new URL(`${BACK}?connect=${r}`, origin));
  if (!canManageOrg(user.role)) return to("forbidden");
  if (!CONNECTORS.slack.configured() || !resolveAppOrigin(url.host)) return to("no-key");
  const { state } = await beginOAuth("pbs_conn_slack", "/api/connectors/slack/callback", user.id, BACK);
  const q = new URLSearchParams({ client_id: process.env.SLACK_CLIENT_ID!, scope: SLACK_SCOPES.join(","), redirect_uri: `${origin}/api/connectors/slack/callback`, state });
  return NextResponse.redirect(`https://slack.com/oauth/v2/authorize?${q}`);
}
