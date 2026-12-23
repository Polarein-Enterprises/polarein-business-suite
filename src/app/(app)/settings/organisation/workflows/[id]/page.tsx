import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { WorkflowEditor } from "@/components/automations/workflows/WorkflowEditor";
import { orgPageUser } from "@/server/org-gate";
import { getWorkflow, workflowOptions } from "@/server/workflow-actions";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("workflows") };
}

/** One workflow: its steps and runs. Another organisation's id, or none, is a 404. */
export default async function OrgWorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  await orgPageUser("workflows");
  const { id } = await params;
  const workflow = await getWorkflow(id);
  if (!workflow.ok) notFound();
  const options = await workflowOptions();
  if (!options.ok) throw new Error(options.error);
  return <WorkflowEditor key={id} first={workflow.data} options={options.data} />;
}
