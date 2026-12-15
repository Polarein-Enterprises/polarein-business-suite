import { OrgTeamspaces } from "@/components/settings/org/OrgTeamspaces";
import { getOrgTeamspaces } from "@/server/org";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "Teamspaces" };

export default async function OrgTeamspacesPage() {
  const user = await getCurrentUser();
  const data = await getOrgTeamspaces(user);
  return <OrgTeamspaces key={user.workspaceId} teamspaces={data.teamspaces} canManage={data.canManage} />;
}
