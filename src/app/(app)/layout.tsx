import { Shell } from "@/components/shell/Shell";
import { getSidebar } from "@/server/pages";
import { getCurrentUser, getViewAs } from "@/server/session";
import { ViewingAsPill } from "@/components/settings/ViewAs";
import { db, schema } from "@/server/db";
import { eq } from "drizzle-orm";
import { DEFAULTS, readSettings, resolveSettings, toCssText, toCssVars } from "@/lib/appearance";
import { SettingsShortcut } from "@/components/settings/SettingsShortcut";
import { RouteEnter } from "@/components/ui/RouteEnter";
import { LiveToasts } from "@/components/shell/LiveToasts";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  const [sidebar, [ws]] = await Promise.all([getSidebar(user), db.select({ name: schema.workspaces.name, settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, user.workspaceId))]);
  return (
    <>
      {/* Appearance settings (workspace defaults, then the person's own) as :root variables, server-rendered before the shell so the first paint already uses them. Values are sanitised in appearance.ts. */}
      <style id="pbs-appearance" dangerouslySetInnerHTML={{ __html: toCssText(toCssVars(resolveSettings(DEFAULTS, ws?.settings, user.settings))) }} />
      <SettingsShortcut />
      <LiveToasts key={user.id} enabled={readSettings(user.settings)["notifications.toasts"] !== false} />
      {(await getViewAs()) ? <ViewingAsPill name={user.name} /> : null}
      <Shell sidebar={sidebar} workspaceName={ws?.name ?? ""} userName={user.name}>
        <RouteEnter>{children}</RouteEnter>
      </Shell>
    </>
  );
}
