import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { BrowseTeamspaces } from "@/components/teamspace/BrowseTeamspaces";
import { getCurrentUser } from "@/server/session";
import { browseTeamspaces } from "@/server/teamspace-join-actions";

export async function generateMetadata() {
  const t = await getTranslations("workspace.teamspace.browse");
  return { title: t("title") };
}

/** 7.6 AC-2: open and closed teamspaces I'm not in. Private ones aren't listed; guests and clients have no such page. */
export default async function BrowsePage() {
  if ((await getCurrentUser()).role === "guest") redirect("/");
  const t = await getTranslations("workspace.teamspace.browse");
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <h1 className="text-title font-semibold">{t("title")}</h1>
      <BrowseTeamspaces rows={await browseTeamspaces()} />
    </div>
  );
}
