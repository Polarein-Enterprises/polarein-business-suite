import { getTranslations } from "next-intl/server";
import { ConnectorsScreen } from "@/components/settings/connectors/ConnectorsScreen";
import { connectorPickerData, listConnectors } from "@/server/connector-actions";
import { githubSettings } from "@/server/github-actions";
import { orgPageUser } from "@/server/org-gate";
import { tallySettings } from "@/server/tally-actions";
import { listWebhooks } from "@/server/webhook-actions";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("connectors") };
}

/** Organisation ▸ Connectors (7.9 AU-5 to AU-11): owners and admins. Everyone else gets a 404. */
export default async function OrgConnectorsPage({ searchParams }: { searchParams: Promise<{ connect?: string }> }) {
  const user = await orgPageUser("connectors");
  const [connectors, webhooks, github, tally, tables, { connect }] = await Promise.all([listConnectors(), listWebhooks(), githubSettings(), tallySettings(), connectorPickerData(), searchParams]);
  return <ConnectorsScreen key={user.workspaceId} owner={user.role === "owner"} connectors={connectors} webhooks={webhooks} github={github} tally={tally} tables={tables} connect={connect} />;
}
