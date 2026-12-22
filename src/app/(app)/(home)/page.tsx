import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ClientHome } from "@/components/workspace/ClientHome";
import { isClient } from "@/lib/access";
import { listClientNav } from "@/server/client-shell";
import { Home } from "@/components/workspace/Home";
import { LAYOUT_KEY, readLayout, resolveLayout } from "@/lib/home-layout";
import { welcomeDue } from "@/server/general/welcome";
import { getBaseUser, getCurrentUser, getWorkspace } from "@/server/session";
import { getHomeExtras, getWorkspaceHome } from "@/server/workspace";

/** The tab shows the organisation's name, so a rename (Settings ▸ Organisation ▸ General) or a switch shows at once. */
export async function generateMetadata() {
  const ws = await getWorkspace((await getCurrentUser()).workspaceId);
  const t = await getTranslations("workspace.home");
  return { title: ws?.name || t("title") };
}

/** The Workspace home: widgets laid out per person (or the workspace default), src/components/workspace/Home.tsx. */
export default async function WorkspacePage() {
  const user = await getCurrentUser();
  const ws = await getWorkspace(user.workspaceId);
  // 7.8 GP-8: asked only here, where a plain sign-in lands, so a link someone was sent is never interrupted.
  if (await welcomeDue((await getBaseUser()) ?? user)) redirect("/welcome");
  // 7.6 AC-14: a client's home is only what is shared with them; with exactly one page and no table, that page opens at once.
  if (isClient(user)) {
    const nav = await listClientNav(user);
    if (nav.pages.length === 1 && !nav.views.length) redirect(`/p/${nav.pages[0].id}`);
    const t = await getTranslations("workspace.home");
    return <ClientHome name={ws?.name ?? t("title")} nav={nav} />;
  }
  const { layout, from } = resolveLayout(user.settings?.[LAYOUT_KEY], ws?.settings?.[LAYOUT_KEY]);
  const shows = (t: string) => layout.widgets.some((w) => w.type === t && !w.hidden);
  const needShared = shows("shared");
  const [home, extras] = await Promise.all([getWorkspaceHome(user), getHomeExtras(user, { shared: needShared, meetings: shows("meetings") })]);
  const mine = home.teamspaces.map(({ position: _p, ...t }) => ({ ...t, archived: false, isMember: true }));
  return (
    <Home
      initial={layout}
      from={from}
      workspaceLayout={readLayout(ws?.settings?.[LAYOUT_KEY])}
      data={{ ...home, ...extras, meId: user.id, meName: user.name, myTeamspaces: home.teamspaces, teamspaces: [...mine, ...extras.teamspaces], shared: needShared ? extras.shared : null }}
    />
  );
}
