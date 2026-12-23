import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { CaptureForm } from "@/components/capture/CaptureForm";
import { allSidebarPages, getSidebar } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

export async function generateMetadata() {
  const t = await getTranslations("workspace.capture");
  return { title: t("title") };
}

/** WS-17: phone-first capture to a page or table. Destinations are the pages and tables in my sidebar. */
export default async function CapturePage() {
  const user = await getCurrentUser();
  if (user.role === "guest") redirect("/");
  const [sidebar, list] = await Promise.all([getSidebar(user), allSidebarPages(user)]);
  const t = await getTranslations("workspace.capture");
  const name = new Map(sidebar.teamspaces.map((t) => [t.id, t.name]));
  const groups = new Map<string, { id: string; title: string; table: boolean }[]>();
  for (const p of list.sort((a, b) => (a.title || "Untitled").localeCompare(b.title || "Untitled"))) {
    const group = p.teamspaceId ? (name.get(p.teamspaceId) ?? t("teamspace")) : t("myPages");
    groups.set(group, [...(groups.get(group) ?? []), { id: p.id, title: p.title || t("untitled"), table: p.kind === "database" }]);
  }
  return <CaptureForm groups={[...groups].map(([label, items]) => ({ label, items }))} />;
}
