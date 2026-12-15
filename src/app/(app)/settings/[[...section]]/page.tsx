import { and, asc, eq, ne } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { ProfileSettings } from "@/components/settings/ProfileSettings";
import { SettingsEditor } from "@/components/settings/SettingsEditor";
import { ViewAsPicker } from "@/components/settings/ViewAs";
import { DEFAULTS, readSettings, resolveSettings } from "@/lib/appearance";
import { db, schema } from "@/server/db";
import { getWorkspaceDefaults } from "@/server/settings-actions";
import { getBaseUser, getCurrentUser, getViewAs, viewAsAllowed } from "@/server/session";

export const metadata = { title: "Settings" };

/** Settings ▸ Account pages (and Developer ▸ View as). /settings itself is My account; on phones it shows the nav. */
export default async function AccountSettingsPage({ params }: { params: Promise<{ section?: string[] }> }) {
  const { section = [] } = await params;
  if (section.length > 1) notFound();
  const page = section[0] ?? "account";
  const user = await getCurrentUser();
  // Account is always the signed-in person (updateProfile saves to them), also under "View as".
  const me = (await getBaseUser()) ?? user;

  if (page === "account") return <ProfileSettings name={me.name} jobTitle={me.jobTitle ?? ""} email={me.email} />;
  if (page === "preferences" || page === "notifications") {
    const ws = await getWorkspaceDefaults();
    return <SettingsEditor scope="me" only={page} initial={readSettings(user.settings, resolveSettings(DEFAULTS, ws, null))} workspace={ws} />;
  }
  if (page === "view-as") {
    if (!viewAsAllowed()) notFound();
    const u = schema.users;
    const people = await db.select({ id: u.id, name: u.name, email: u.email }).from(u).where(and(eq(u.workspaceId, me.workspaceId), eq(u.active, true), ne(u.id, me.id))).orderBy(asc(u.name));
    return <ViewAsPicker people={people} current={(await getViewAs())?.id ?? null} />;
  }
  if (page === "organisation") redirect("/settings/organisation/general");
  notFound();
}
