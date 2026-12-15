import { Home } from "@/components/workspace/Home";
import { LAYOUT_KEY, readLayout, resolveLayout } from "@/lib/home-layout";
import { getCurrentUser, getWorkspace } from "@/server/session";
import { getHomeExtras, getWorkspaceHome } from "@/server/workspace";

/** The tab shows the organisation's name, so a rename (Settings ▸ Organisation ▸ General) or a switch shows at once. */
export async function generateMetadata() {
  const ws = await getWorkspace((await getCurrentUser()).workspaceId);
  return { title: ws?.name || "Workspace" };
}

/** The Workspace home: widgets laid out per person (or the workspace default), src/components/workspace/Home.tsx. */
export default async function WorkspacePage() {
  const user = await getCurrentUser();
  const ws = await getWorkspace(user.workspaceId);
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
