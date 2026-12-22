import { getTranslations } from "next-intl/server";
import { OrgBillingForm } from "@/components/settings/org/OrgBillingForm";
import { getOrgGeneral } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("billing") };
}

export default async function OrgBillingPage() {
  const user = await orgPageUser("billing");
  const org = await getOrgGeneral(user);
  const d = org.details;
  // key: a fresh form per organisation. Not per save: fields save one at a time and keep their focus and "Saved".
  return (
    <OrgBillingForm
      key={user.workspaceId}
      billing={org.billing}
      company={{ name: d.legalName || org.name, taxId: d.taxId, address: d.address }}
      canManage={org.canManage}
    />
  );
}
