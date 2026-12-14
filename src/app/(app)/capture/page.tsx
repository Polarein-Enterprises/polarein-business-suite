import { CaptureForm } from "@/components/capture/CaptureForm";
import { getSidebar } from "@/server/pages";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "Quick capture" };

/** WS-17: phone-first capture to a page or table. Destinations are the pages and tables in my sidebar. */
export default async function CapturePage() {
  const sidebar = await getSidebar(await getCurrentUser());
  const name = new Map(sidebar.teamspaces.map((t) => [t.id, t.name]));
  const groups = new Map<string, { id: string; title: string; table: boolean }[]>();
  for (const p of [...sidebar.pages].sort((a, b) => (a.title || "Untitled").localeCompare(b.title || "Untitled"))) {
    const group = p.teamspaceId ? (name.get(p.teamspaceId) ?? "Teamspace") : "My pages";
    groups.set(group, [...(groups.get(group) ?? []), { id: p.id, title: p.title || "Untitled", table: p.kind === "database" }]);
  }
  return <CaptureForm groups={[...groups].map(([label, items]) => ({ label, items }))} />;
}
