import { OrgTeamspaces } from "@/components/settings/org/OrgTeamspaces";
import { getOrgTeamspaces } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "Teamspaces" };

export default async function OrgTeamspacesPage() {
  const user = await orgPageUser("teamspaces");
  const data = await getOrgTeamspaces(user);
  return <OrgTeamspaces key={user.workspaceId} teamspaces={data.teamspaces} canManage={data.canManage} canCreate={data.canCreate} memberCount={data.memberCount} />;
}
