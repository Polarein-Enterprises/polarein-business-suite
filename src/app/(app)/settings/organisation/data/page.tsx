/* 7.8 GP-4: Settings ▸ Organisation ▸ Data, the full export. Owners only; the server actions refuse anyone else too. */
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { DataPanel } from "@/components/settings/data/DataPanel";
import { resolveUserLocale } from "@/lib/format";
import { getCurrentUser, getWorkspace } from "@/server/session";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("data") };
}

export default async function DataPage() {
  const user = await getCurrentUser();
  if (user.role !== "owner") notFound();
  const ws = await getWorkspace(user.workspaceId);
  if (!ws) notFound();
  return (
    <DataPanel key={user.workspaceId} orgName={ws.name} locale={resolveUserLocale(user.settings, ws.settings)} />
  );
}
