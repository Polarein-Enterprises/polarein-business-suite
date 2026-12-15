import { SettingsEditor } from "@/components/settings/SettingsEditor";
import { DEFAULTS, readSettings, resolveSettings } from "@/lib/appearance";
import { getWorkspaceDefaults } from "@/server/settings-actions";
import { ViewAsPicker } from "@/components/settings/ViewAs";
import { getBaseUser, getCurrentUser, getViewAs, viewAsAllowed } from "@/server/session";
import { db, schema } from "@/server/db";
import { and, asc, eq, ne } from "drizzle-orm";
import { EmailSettings } from "@/components/settings/EmailSettings";
import { ProfileSettings } from "@/components/settings/ProfileSettings";
import { getEmailSettings, listOutbox } from "@/server/send-actions";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await getCurrentUser();
  const [email, outbox, wsDefaults, base] = await Promise.all([getEmailSettings(), listOutbox(), getWorkspaceDefaults(), getBaseUser()]);
  // Profile is always the signed-in person (updateProfile saves to them), also under "View as".
  const me = base ?? user;
  const profile = <ProfileSettings name={me.name} jobTitle={me.jobTitle ?? ""} email={me.email} />;
  const editor = <SettingsEditor initial={readSettings(user.settings, resolveSettings(DEFAULTS, wsDefaults, null))} workspace={wsDefaults} />;
  const workspace = <EmailSettings initial={email} outbox={outbox.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))} />;
  if (!viewAsAllowed())
    return (
      <div data-settings-page className="flex flex-col gap-8">
        {editor}
        {profile}
        {workspace}
      </div>
    );
  const viewAs = await getViewAs();
  const dev = me;
  const u = schema.users;
  const people = await db.select({ id: u.id, name: u.name, email: u.email }).from(u).where(and(eq(u.workspaceId, dev.workspaceId), eq(u.active, true), ne(u.id, dev.id))).orderBy(asc(u.name));
  return (
    <div data-settings-page className="flex flex-col gap-8">
      {editor}
      {profile}
      {workspace}
      <ViewAsPicker people={people} current={viewAs?.id ?? null} />
    </div>
  );
}
