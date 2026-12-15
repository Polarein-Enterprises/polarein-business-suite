import { OrgMembers } from "@/components/settings/org/OrgMembers";
import { OrgTeams } from "@/components/settings/org/OrgTeams";
import { getOrgPeople } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "People" };

export default async function OrgPeoplePage() {
  const user = await orgPageUser("people");
  const data = await getOrgPeople(user);
  return (
    <>
      <OrgMembers key={user.workspaceId} people={data.people} canManage={data.canManage} meId={user.id} meRole={user.role} />
      <OrgTeams key={user.workspaceId + "t"} teams={data.teams} people={data.people} canManage={data.canManage} />
    </>
  );
}
