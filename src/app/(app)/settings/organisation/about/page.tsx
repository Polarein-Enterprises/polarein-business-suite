/* 7.8 GP-2, GP-11: Settings ▸ Organisation ▸ About and health. Owners and admins. The checks run on every load and Refresh. */
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { AboutPanel } from "@/components/settings/about/AboutPanel";
import { resolveUserLocale } from "@/lib/format";
import { canManageOrg } from "@/lib/org";
import { getAboutInfo } from "@/server/general/about";
import { getCurrentUser, getWorkspace } from "@/server/session";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("about") };
}

export default async function AboutPage() {
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) notFound();
  const [info, ws] = await Promise.all([getAboutInfo(), getWorkspace(user.workspaceId)]);
  return (
    <AboutPanel key={user.workspaceId} info={info} checkedAt={new Date().toISOString()} locale={resolveUserLocale(user.settings, ws?.settings)} />
  );
}
