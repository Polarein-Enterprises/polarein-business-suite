import { eq } from "drizzle-orm";
import { Home } from "@/components/workspace/Home";
import { LAYOUT_KEY, readLayout, resolveLayout } from "@/lib/home-layout";
import { db, schema } from "@/server/db";
import { getCurrentUser } from "@/server/session";
import { getHomeExtras, getWorkspaceHome } from "@/server/workspace";

export const metadata = { title: "Workspace" };

/** The Workspace home: widgets laid out per person (or the workspace default), src/components/workspace/Home.tsx. */
export default async function WorkspacePage() {
  const user = await getCurrentUser();
  const [ws] = await db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, user.workspaceId));
  const { layout, from } = resolveLayout(user.settings?.[LAYOUT_KEY], ws?.settings?.[LAYOUT_KEY]);
  const needShared = layout.widgets.some((w) => w.type === "shared" && !w.hidden);
  const [home, extras] = await Promise.all([getWorkspaceHome(user), getHomeExtras(user, { shared: needShared })]);
  const mine = home.teamspaces.map(({ position: _p, ...t }) => ({ ...t, archived: false, isMember: true }));
  return (
    <Home
      initial={layout}
      from={from}
      workspaceLayout={readLayout(ws?.settings?.[LAYOUT_KEY])}
      data={{ ...home, ...extras, meId: user.id, myTeamspaces: home.teamspaces, teamspaces: [...mine, ...extras.teamspaces], shared: needShared ? extras.shared : null }}
    />
  );
}
