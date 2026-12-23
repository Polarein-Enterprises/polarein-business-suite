import { getTranslations } from "next-intl/server";
import { WorkflowList } from "@/components/automations/workflows/WorkflowList";
import { orgPageUser } from "@/server/org-gate";
import { listWorkflows } from "@/server/workflow-actions";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("workflows") };
}

/** Organisation ▸ Workflows (7.9 AU-13): owners and admins. Everyone else gets a 404. */
export default async function OrgWorkflowsPage() {
  const user = await orgPageUser("workflows");
  const r = await listWorkflows();
  if (!r.ok) throw new Error(r.error);
  return <WorkflowList key={user.workspaceId} workflows={r.data} />;
}
