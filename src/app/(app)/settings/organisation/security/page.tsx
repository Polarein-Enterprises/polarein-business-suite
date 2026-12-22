import { getTranslations } from "next-intl/server";
import { OrgSecurity } from "@/components/settings/org/OrgSecurity";
import { orgPageUser } from "@/server/org-gate";
import { orgSecurity } from "@/server/org-security";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("security") };
}

/** Organisation ▸ Security: owners edit, admins read. */
export default async function OrgSecurityPage() {
  const user = await orgPageUser("security");
  const security = await orgSecurity(user.workspaceId);
  return <OrgSecurity key={user.workspaceId} initial={security} canEdit={user.role === "owner"} />;
}
