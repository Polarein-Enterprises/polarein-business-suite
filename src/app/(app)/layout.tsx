import { Shell } from "@/components/shell/Shell";
import { DeviceAudio } from "@/components/meetings/live/DeviceAudio";
import { getSidebar } from "@/server/pages";
import { isClient } from "@/lib/access";
import { listClientNav } from "@/server/client-shell";
import { recentItems } from "@/server/workspace";
import { readSections, SECTIONS_KEY } from "@/lib/sidebar-prefs";
import { connection } from "next/server";
import { getBaseUser, getCurrentUser, getSignedInEmail, getViewAs, getWorkspace } from "@/server/session";
import { getMyGoogleStatus } from "@/server/google/connection";
import { getCredential } from "@/server/integrations";
import { organisationCreation } from "@/server/org-security";
import { isEmergencySession, workspaceList } from "@/server/auth";
import { getTranslations } from "next-intl/server";
import { ViewingAsPill } from "@/components/settings/ViewAs";
import { DEFAULTS, readSettings, resolveSettings, toCssText, toCssVars } from "@/lib/appearance";
import { SettingsShortcut } from "@/components/settings/SettingsShortcut";
import { RouteEnter } from "@/components/ui/RouteEnter";
import { LiveToasts } from "@/components/shell/LiveToasts";
import { RecordPrompt } from "@/components/shell/RecordPrompt";
import { FileMoveHost } from "@/components/drive/FileMoveMenu";
import { OfflineUser } from "@/components/page/OfflineUser";
import { db, schema } from "@/server/db";
import { and, eq, isNull } from "drizzle-orm";
import { DeletedOrgScreen } from "@/components/settings/org/DeletedOrgScreen";
import type { OrgRole } from "@/lib/org";
import { deletesOn } from "@/lib/org-lifecycle";
import { InviteDialogHost } from "@/components/settings/org/InviteDialog";
import { canInvite as canInviteBy, readSecurity } from "@/lib/org-security";
import { AppProviders } from "@/i18n/AppProviders";
import { WelcomeLayer } from "@/components/welcome/WelcomeLayer";
import { welcomeState } from "@/server/general/welcome";

/** The account menu’s links into this workspace: the PBS Bugs "Report a bug" form and the "PBS — Home" page, when they exist. */
async function accountLinks(workspaceId: string) {
  const { pages: p, databaseForms: f } = schema;
  const [[bug], [home]] = await Promise.all([
    db.select({ token: f.token }).from(f).innerJoin(p, eq(p.id, f.databasePageId)).where(and(eq(p.workspaceId, workspaceId), eq(p.title, "PBS Bugs"), isNull(p.deletedAt), eq(f.enabled, true), isNull(f.deletedAt))).limit(1),
    db.select({ id: p.id }).from(p).where(and(eq(p.workspaceId, workspaceId), eq(p.title, "PBS — Home"), isNull(p.deletedAt))).limit(1),
  ]);
  return { bugForm: bug?.token ?? null, homeId: home?.id ?? null };
}

/** The sidebar's Connect Google row: only for a member (not a guest) of an organisation whose server has Google keys, and only while not connected. Two small reads. */
async function googleConnectMode(workspaceId: string, userId: string, role: string): Promise<"connect" | "reconnect" | null> {
  if (role === "guest") return null;
  try {
    const [key, st] = await Promise.all([getCredential(workspaceId, "google"), getMyGoogleStatus(workspaceId, userId)]);
    if (!key || st.state === "connected") return null;
    return st.state === "needs_reconnect" ? "reconnect" : "connect";
  } catch {
    return null; // a failed read must never break the app shell
  }
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Per request, always: in production nothing here reads cookies (View as is dev-only), so without this Next
  // prerendered /, /inbox and /settings at build time with that moment's sidebar and inbox, frozen until the next deploy.
  await connection();
  const user = await getCurrentUser();
  const email = (await getSignedInEmail()) ?? user.email;
  const [memberSidebar, recent, ws, workspaces, me, links, mayCreateOrg, welcome] = await Promise.all([getSidebar(user), recentItems(user), getWorkspace(user.workspaceId), workspaceList(email), getBaseUser(), accountLinks(user.workspaceId), organisationCreation(email), getBaseUser().then((m) => (m && m.role !== "guest" ? welcomeState(m) : null))]);
  // 7.6 AC-14: a client's shell lists only what is shared with them: no teamspaces, favourites or colleagues' emails.
  // The shell shows no people list, so names and emails stay on the server.
  const { people: _, ...tree } = memberSidebar;
  const sidebar = isClient(user) ? { ...tree, teamspaces: [], pages: [], favorites: [], shared: [], client: await listClientNav(user) } : tree;
  // The switcher lists the signed-in email's workspaces; under "View as" the current one is still mine.
  // role and canInvite are the effective person's (View as included), so the menus hide what they can't do.
  const role = user.role as OrgRole;
  const canInvite = canInviteBy(readSecurity(ws?.settings), role);
  const emergency = (await isEmergencySession()) ? (await getTranslations("workspace.emergency"))("bar") : null;
  const account = { email, currentId: me?.workspaceId ?? user.workspaceId, role, canInvite, canCreateOrg: mayCreateOrg.ok, workspaces, ...links };
  const googleConnect = me ? await googleConnectMode(me.workspaceId, me.id, me.role) : null;
  // Pending deletion (only its owners get here): one screen with Cancel deletion instead of the app.
  if (ws?.deletedAt)
    return (
      <AppProviders>
        <DeletedOrgScreen name={ws.name} deletesOn={deletesOn(ws.deletedAt)} account={account} />
      </AppProviders>
    );
  return (
    <AppProviders>
      {/* Appearance settings (workspace defaults, then the person's own) as :root variables, server-rendered before the shell so the first paint already uses them. Values are sanitised in appearance.ts. */}
      <style id="pbs-appearance" dangerouslySetInnerHTML={{ __html: toCssText(toCssVars(resolveSettings(DEFAULTS, ws?.settings, user.settings))) }} />
      <SettingsShortcut />
      {/* 7.6 AC-8: a red bar on every screen of an emergency session; the shell moves down to make room. */}
      {emergency ? (
        <>
          <style>{".app-frame{padding-top:28px}.app-frame .sticky.top-0{top:28px}.app-frame .h-dvh{height:calc(100dvh - 28px)}.app-frame .preview-bar{top:28px}"}</style>
          <div role="status" className="fixed inset-x-0 top-0 z-50 flex h-7 items-center justify-center bg-(--danger-fill) text-sm font-medium text-white">{emergency}</div>
        </>
      ) : null}
      <DeviceAudio userId={me?.id ?? user.id} />
      {canInvite ? <InviteDialogHost key={account.currentId} /> : null}
      <LiveToasts key={user.id} enabled={readSettings(user.settings)["notifications.toasts"] !== false} />
      <RecordPrompt key={`rp${user.id}`} enabled={user.role !== "guest"} />
      <FileMoveHost />
      {(await getViewAs()) ? <ViewingAsPill name={user.name} /> : null}
      <OfflineUser id={user.id}>
        {/* key: switching organisation remounts the shell, so no client state (tree, drafts, open menus) carries over. */}
        <Shell key={account.currentId} googleConnect={googleConnect} sidebar={sidebar} recent={recent} sections={readSections(user.settings?.[SECTIONS_KEY])} workspaceName={ws?.name ?? ""} userName={user.name} account={account}>
          <RouteEnter>{children}</RouteEnter>
        </Shell>
      </OfflineUser>
      {/* 7.8 GP-8: the tour and tips, only for people with a welcome still open or tips to show. */}
      {welcome && (welcome.tips.show || (welcome.step === "tour" && welcome.status !== "completed" && welcome.status !== "skipped")) ? <WelcomeLayer /> : null}
    </AppProviders>
  );
}
