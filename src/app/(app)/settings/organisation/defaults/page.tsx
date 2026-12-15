import { SettingsEditor } from "@/components/settings/SettingsEditor";
import { DEFAULTS, readSettings, resolveSettings } from "@/lib/appearance";
import { orgPageUser } from "@/server/org-gate";
import { getWorkspaceDefaults } from "@/server/settings-actions";

export const metadata = { title: "Defaults" };

/** Organisation ▸ Defaults: theme, formats, time zone, history and embeds everyone starts with. Owners and admins. */
export default async function OrgDefaultsPage() {
  const user = await orgPageUser("defaults");
  const ws = await getWorkspaceDefaults();
  return <SettingsEditor key={user.workspaceId} scope="workspace" initial={readSettings(user.settings, resolveSettings(DEFAULTS, ws, null))} workspace={ws} />;
}
