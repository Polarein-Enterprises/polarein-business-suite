/* 7.8 GP-4: Settings ▸ Organisation ▸ Data, the full export. Owners only; the server actions refuse anyone else too. */
import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { DataPanel } from "@/components/settings/data/DataPanel";
import { areaMessages } from "@/i18n/request";
import { resolveUserLocale } from "@/lib/format";
import { getCurrentUser, getWorkspace } from "@/server/session";

export const metadata = { title: "Data" };

export default async function DataPage() {
  const user = await getCurrentUser();
  if (user.role !== "owner") notFound();
  const [ws, messages] = await Promise.all([getWorkspace(user.workspaceId), areaMessages("data")]);
  if (!ws) notFound();
  return (
    <NextIntlClientProvider messages={messages}>
      <DataPanel key={user.workspaceId} orgName={ws.name} locale={resolveUserLocale(user.settings, ws.settings)} />
    </NextIntlClientProvider>
  );
}
