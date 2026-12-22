/* GET /api/connectors/slack/callback (7.9 AU-6): checks the state and that the person is still an owner or admin, then stores the bot token sealed. */
import { NextResponse } from "next/server";
import { resolveAppOrigin } from "@/lib/app-url";
import { canManageOrg } from "@/lib/org";
import { finishOAuth } from "@/server/connections";
import { ConnectorError } from "@/server/connectors/connections";
import { exchangeSlackCode, saveSlackInstall } from "@/server/connectors/slack";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const user = await getCurrentUser();
  const origin = resolveAppOrigin(url.host) ?? url.origin;
  const { verifier } = await finishOAuth("pbs_conn_slack", "/api/connectors/slack/callback", user.id, url.searchParams.get("state"));
  const to = (r: string) => NextResponse.redirect(new URL(`/settings/organisation/connectors?connect=${r}`, origin));
  if (!canManageOrg(user.role)) return to("forbidden");
  const code = url.searchParams.get("code");
  if (url.searchParams.has("error") || !code || !verifier) return to("failed");
  const grant = await exchangeSlackCode(code, `${origin}/api/connectors/slack/callback`);
  if (!grant) return to("failed");
  try {
    await saveSlackInstall({ id: user.id, workspaceId: user.workspaceId }, grant);
  } catch (e) {
    if (e instanceof ConnectorError) return to("taken");
    throw e;
  }
  return to("slack");
}
