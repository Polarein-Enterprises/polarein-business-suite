import { getTranslations } from "next-intl/server";
import { SettingsEditor } from "@/components/settings/SettingsEditor";
import { DEFAULTS, readSettings, resolveSettings } from "@/lib/appearance";
import { getWorkspaceGeneralSettings } from "@/server/general/general-settings-actions";
import { orgPageUser } from "@/server/org-gate";
import { getWorkspaceDefaults } from "@/server/settings-actions";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("defaults") };
}

/** Organisation ▸ Defaults: theme, formats, time zone, history and embeds everyone starts with. Owners and admins. */
export default async function OrgDefaultsPage() {
  const user = await orgPageUser("defaults");
  const [ws, g] = await Promise.all([getWorkspaceDefaults(), getWorkspaceGeneralSettings()]);
  return (
    <SettingsEditor key={user.workspaceId} scope="workspace" initial={readSettings(user.settings, resolveSettings(DEFAULTS, ws, null))} workspace={ws} stored={g.stored} />
  );
}
