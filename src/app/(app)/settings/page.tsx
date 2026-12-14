import { SettingsEditor } from "@/components/settings/SettingsEditor";
import { readSettings } from "@/lib/appearance";
import { ViewAsPicker } from "@/components/settings/ViewAs";
import { getCurrentUser, getDevUser, getViewAs, viewAsAllowed } from "@/server/session";
import { db, schema } from "@/server/db";
import { and, asc, eq, ne } from "drizzle-orm";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!viewAsAllowed()) return <SettingsEditor initial={readSettings(user.settings)} />;
  const [dev, viewAs] = await Promise.all([getDevUser(), getViewAs()]);
  const u = schema.users;
  const people = await db.select({ id: u.id, name: u.name, email: u.email }).from(u).where(and(eq(u.workspaceId, dev.workspaceId), eq(u.active, true), ne(u.id, dev.id))).orderBy(asc(u.name));
  return (
    <div className="flex flex-col gap-8">
      <SettingsEditor initial={readSettings(user.settings)} />
      <ViewAsPicker people={people} current={viewAs?.id ?? null} />
    </div>
  );
}
