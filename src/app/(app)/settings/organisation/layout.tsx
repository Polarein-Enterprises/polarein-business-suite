import { SettingsNav } from "@/components/settings/SettingsNav";
import { getCurrentUser, getWorkspace } from "@/server/session";

/** Settings ▸ Organisation: the settings nav beside one section. Everything is the current organisation's (pbs_ws). */
export default async function OrganisationLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  const ws = await getWorkspace(user.workspaceId);
  return (
    <div className="flex max-w-[calc(180px+48rem)] flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-title font-semibold">Settings</h1>
        <p className="text-sm text-ink-3">Organisation settings for {ws?.name ?? "this organisation"}. Switching organisation shows its own.</p>
      </div>
      <div className="grid gap-6 min-[900px]:grid-cols-[156px_minmax(0,1fr)]">
        <SettingsNav />
        <div className="flex min-w-0 flex-col gap-6">{children}</div>
      </div>
    </div>
  );
}
