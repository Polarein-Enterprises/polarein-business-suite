import { OrgBillingForm } from "@/components/settings/org/OrgBillingForm";
import { getOrgGeneral } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "Billing details" };

export default async function OrgBillingPage() {
  const user = await orgPageUser("billing");
  const org = await getOrgGeneral(user);
  return <OrgBillingForm key={user.workspaceId + JSON.stringify(org.billing)} billing={org.billing} canManage={org.canManage} />;
}
