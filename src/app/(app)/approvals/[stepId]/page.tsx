import { getTranslations } from "next-intl/server";
import { ApprovalView } from "@/components/automations/workflows/ApprovalView";
import { getApproval } from "@/server/workflow-actions";

export async function generateMetadata() {
  return { title: (await getTranslations("workflows.approval"))("tabTitle") };
}

/**
 * 7.9 AU-13: one approval. Signed in only; anyone it isn't waiting for is told just that, whatever the reason.
 */
export default async function ApprovalPage({ params }: { params: Promise<{ stepId: string }> }) {
  const { stepId } = await params;
  const r = await getApproval(stepId);
  return (
    <div className="mx-auto w-full max-w-xl py-6">
      <ApprovalView key={r.ok ? r.data.version : "gone"} approval={r.ok ? r.data : null} />
    </div>
  );
}
