import { OrgRoles } from "@/components/settings/org/OrgRoles";
import { orgPageUser } from "@/server/org-gate";
import { listRoles } from "@/server/role-actions";

export const metadata = { title: "Roles" };

/** Organisation ▸ Roles (AC-19, AC-20): the built-in roles' matrix, and custom roles for Members. Owners and admins. */
export default async function OrgRolesPage() {
  const user = await orgPageUser("roles");
  const data = await listRoles();
  return <OrgRoles key={user.workspaceId} initial={data} />;
}
