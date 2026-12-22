import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { KeysConnections } from "@/components/settings/KeysConnections";
import { dataRoot } from "@/server/meetings/core";
import { getMeetingSettings } from "@/server/meetings/admin";
import { googleRedirectUri, microsoftRedirectUri, webexRedirectUri } from "@/server/connections";
import { myGoogleConnection, myMicrosoftConnection, myWebexConnection } from "@/server/integration-actions";
import { getGoogleHealth } from "@/server/google/connection";
import { getCredential, listIntegrations } from "@/server/integrations";
import { orgPageUser } from "@/server/org-gate";
import { getEmailSettings } from "@/server/send-actions";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("keys") };
}

/** Organisation ▸ Keys & connections (7.3 phase B): owners and admins. Secrets never reach this page, only "set" and the last 4 characters. */
export default async function KeysPage({ searchParams }: { searchParams: Promise<{ connect?: string }> }) {
  const user = await orgPageUser("keys");
  const gcred = await getCredential(user.workspaceId, "google");
  const health = await getGoogleHealth(user.workspaceId, gcred?.values.clientId ?? null);
  const [views, email, google, microsoft, webex, settings, h, sp] = await Promise.all([listIntegrations(user.workspaceId), getEmailSettings(), myGoogleConnection(), myMicrosoftConnection(), myWebexConnection(), getMeetingSettings(user), headers(), searchParams]);
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3100";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return <KeysConnections key={user.workspaceId} initial={views} email={{ mode: email.mode }} storageDir={dataRoot()} redirectUri={googleRedirectUri(`${proto}://${host}`)} google={google} microsoft={microsoft} microsoftRedirectUri={microsoftRedirectUri(`${proto}://${host}`)} webex={webex} webexRedirectUri={webexRedirectUri(`${proto}://${host}`)} defaultPlatform={settings.defaultPlatform} connect={sp.connect ?? null} health={health} />;
}
