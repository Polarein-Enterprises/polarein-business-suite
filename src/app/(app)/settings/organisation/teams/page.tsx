import { OrgTeams } from "@/components/settings/org/OrgTeams";
import { getOrgPeople } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "Teams" };

export default async function OrgTeamsPage() {
  const user = await orgPageUser("people");
  const data = await getOrgPeople(user);
  return <OrgTeams key={user.workspaceId} teams={data.teams} people={data.people} canManage={data.canManage} />;
}
