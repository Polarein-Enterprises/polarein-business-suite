import { SettingsEditor } from "@/components/settings/SettingsEditor";
import { readSettings } from "@/lib/appearance";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await getCurrentUser();
  return <SettingsEditor initial={readSettings(user.settings)} />;
}
