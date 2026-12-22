import { getTranslations } from "next-intl/server";
import { SettingsShell } from "@/components/settings/SettingsNav";
import { avatarOf } from "@/lib/avatar";
import { readGeneralSettings } from "@/lib/general-settings";
import { orgMark } from "@/lib/org";
import { hasCapability } from "@/server/capabilities";
import { getBaseUser, getCurrentUser, getWorkspace, viewAsAllowed } from "@/server/session";

/** Settings: Account and Organisation pages beside one left nav. Everything is the current organisation's (pbs_ws). */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  const [ws, base] = await Promise.all([getWorkspace(user.workspaceId), getBaseUser()]);
  const me = base ?? user;
  const extraOrg = user.role === "member" && (await hasCapability(user, "view_audit")) ? ["audit"] : [];
  return (
    <SettingsShell
      // key: switching organisation remounts the shell, so nothing from the last one lingers.
      key={user.workspaceId}
      me={{ name: me.name, email: me.email, avatarUrl: avatarOf(me.settings) }}
      org={{ name: ws?.name ?? (await getTranslations("settings.tabTitle"))("general"), ...orgMark(ws?.settings) }}
      role={user.role}
      developer={viewAsAllowed()}
      extraOrg={extraOrg}
      support={readGeneralSettings(ws?.settings)["support.contact"]}
    >
      {children}
    </SettingsShell>
  );
}
