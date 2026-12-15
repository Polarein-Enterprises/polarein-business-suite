import { OrgGeneralForm } from "@/components/settings/org/OrgGeneralForm";
import { getOrgGeneral } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "Organisation" };

export default async function OrgGeneralPage() {
  const user = await orgPageUser("general");
  const org = await getOrgGeneral(user);
  // key: a fresh form per organisation (and after a save), so switching never shows the last one's values.
  return <OrgGeneralForm key={user.workspaceId + org.name + JSON.stringify(org.details)} org={org} />;
}
