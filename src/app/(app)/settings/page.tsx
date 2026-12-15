import { SettingsEditor } from "@/components/settings/SettingsEditor";
import { DEFAULTS, readSettings, resolveSettings } from "@/lib/appearance";
import { getWorkspaceDefaults } from "@/server/settings-actions";
import { ViewAsPicker } from "@/components/settings/ViewAs";
import { getBaseUser, getCurrentUser, getViewAs, viewAsAllowed } from "@/server/session";
import { db, schema } from "@/server/db";
import { and, asc, eq, ne } from "drizzle-orm";
import { EmailSettings } from "@/components/settings/EmailSettings";
import { getEmailSettings, listOutbox } from "@/server/send-actions";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await getCurrentUser();
  const [email, outbox, wsDefaults] = await Promise.all([getEmailSettings(), listOutbox(), getWorkspaceDefaults()]);
  const editor = <SettingsEditor initial={readSettings(user.settings, resolveSettings(DEFAULTS, wsDefaults, null))} workspace={wsDefaults} />;
  const workspace = <EmailSettings initial={email} outbox={outbox.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))} />;
  if (!viewAsAllowed())
    return (
      <div data-settings-page className="flex flex-col gap-8">
        {editor}
        {workspace}
      </div>
    );
  const [me, viewAs] = await Promise.all([getBaseUser(), getViewAs()]);
  const dev = me ?? user;
  const u = schema.users;
  const people = await db.select({ id: u.id, name: u.name, email: u.email }).from(u).where(and(eq(u.workspaceId, dev.workspaceId), eq(u.active, true), ne(u.id, dev.id))).orderBy(asc(u.name));
  return (
    <div data-settings-page className="flex flex-col gap-8">
      {editor}
      {workspace}
      <ViewAsPicker people={people} current={viewAs?.id ?? null} />
    </div>
  );
}
