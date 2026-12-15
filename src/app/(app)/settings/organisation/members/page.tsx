import { OrgMembers } from "@/components/settings/org/OrgMembers";
import { getOrgPeople } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "Members" };

export default async function OrgMembersPage() {
  const user = await orgPageUser("people");
  const data = await getOrgPeople(user);
  return <OrgMembers key={user.workspaceId} people={data.people} canManage={data.canManage} meId={user.id} meRole={user.role} />;
}
