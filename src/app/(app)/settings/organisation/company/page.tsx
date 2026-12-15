import { OrgCompanyForm } from "@/components/settings/org/OrgCompanyForm";
import { getOrgGeneral } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "Company details" };

export default async function OrgCompanyPage() {
  const user = await orgPageUser("company");
  const org = await getOrgGeneral(user);
  // key: a fresh form per organisation. Not per save: fields save one at a time and keep their focus and "Saved".
  return <OrgCompanyForm key={user.workspaceId} orgName={org.name} details={org.details} canManage={org.canManage} />;
}
