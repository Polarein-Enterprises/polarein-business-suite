import { getTranslations } from "next-intl/server";
import { RebuildPanel } from "@/components/search/RebuildPanel";
import { orgPageUser } from "@/server/org-gate";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("search") };
}

/** Organisation ▸ Search and alerts (7.7 SN-4): Rebuild search. Owners and admins. */
export default async function OrgSearchPage() {
  await orgPageUser("search");
  return <RebuildPanel />;
}
