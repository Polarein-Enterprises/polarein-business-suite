import { Shell } from "@/components/shell/Shell";
import { getSidebar } from "@/server/pages";
import { connection } from "next/server";
import { getCurrentUser, getViewAs, getWorkspace } from "@/server/session";
import { ViewingAsPill } from "@/components/settings/ViewAs";
import { DEFAULTS, readSettings, resolveSettings, toCssText, toCssVars } from "@/lib/appearance";
import { SettingsShortcut } from "@/components/settings/SettingsShortcut";
import { RouteEnter } from "@/components/ui/RouteEnter";
import { LiveToasts } from "@/components/shell/LiveToasts";
import { OfflineUser } from "@/components/page/OfflineUser";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Per request, always: in production nothing here reads cookies (View as is dev-only), so without this Next
  // prerendered /, /inbox and /settings at build time with that moment's sidebar and inbox, frozen until the next deploy.
  await connection();
  const user = await getCurrentUser();
  const [sidebar, ws] = await Promise.all([getSidebar(user), getWorkspace(user.workspaceId)]);
  return (
    <>
      {/* Appearance settings (workspace defaults, then the person's own) as :root variables, server-rendered before the shell so the first paint already uses them. Values are sanitised in appearance.ts. */}
      <style id="pbs-appearance" dangerouslySetInnerHTML={{ __html: toCssText(toCssVars(resolveSettings(DEFAULTS, ws?.settings, user.settings))) }} />
      <SettingsShortcut />
      <LiveToasts key={user.id} enabled={readSettings(user.settings)["notifications.toasts"] !== false} />
      {(await getViewAs()) ? <ViewingAsPill name={user.name} /> : null}
      <OfflineUser id={user.id}>
        <Shell sidebar={sidebar} workspaceName={ws?.name ?? ""} userName={user.name}>
          <RouteEnter>{children}</RouteEnter>
        </Shell>
      </OfflineUser>
    </>
  );
}
