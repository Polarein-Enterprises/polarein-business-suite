/* 7.8 GP-2, GP-11: Settings ▸ Organisation ▸ About and health. Owners and admins. The checks run on every load and Refresh. */
import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { AboutPanel } from "@/components/settings/about/AboutPanel";
import { areaMessages } from "@/i18n/request";
import { resolveUserLocale } from "@/lib/format";
import { canManageOrg } from "@/lib/org";
import { getAboutInfo } from "@/server/general/about";
import { getCurrentUser, getWorkspace } from "@/server/session";

export const metadata = { title: "About and health" };

export default async function AboutPage() {
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) notFound();
  const [info, ws, messages] = await Promise.all([getAboutInfo(), getWorkspace(user.workspaceId), areaMessages("about", "setup")]);
  return (
    <NextIntlClientProvider messages={messages}>
      <AboutPanel key={user.workspaceId} info={info} checkedAt={new Date().toISOString()} locale={resolveUserLocale(user.settings, ws?.settings)} />
    </NextIntlClientProvider>
  );
}
