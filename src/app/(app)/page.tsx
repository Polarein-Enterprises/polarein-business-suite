import { WorkspaceTree } from "@/components/shell/Shell";
import { getSidebar } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "Workspace" };

export default async function WorkspacePage() {
  const sidebar = await getSidebar(await getCurrentUser());
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <h1 className="text-title font-semibold">Workspace</h1>
      <WorkspaceTree sidebar={sidebar} />
    </div>
  );
}
