import { and, asc, eq, ne } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { SessionsList } from "@/components/settings/SessionsList";
import { listSessions } from "@/server/session-actions";
import { headers } from "next/headers";
import { devAutologin } from "@/server/session";
import { parseUserAgent } from "@/lib/user-agent";
import { ProfileSettings } from "@/components/settings/ProfileSettings";
import { SettingsEditor } from "@/components/settings/SettingsEditor";
import { ViewAsPicker } from "@/components/settings/ViewAs";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { DEFAULTS, readSettings, resolveSettings } from "@/lib/appearance";
import { avatarOf } from "@/lib/avatar";
import { db, schema } from "@/server/db";
import { getWorkspaceDefaults } from "@/server/settings-actions";
import { getBaseUser, getCurrentUser, getSignedInEmail, getViewAs, getWorkspace, viewAsAllowed } from "@/server/session";
import { memberships } from "@/server/auth";
import { OrgDangerZone } from "@/components/settings/org/OrgDangerZone";
import { VoiceProfile } from "@/components/settings/meetings/VoiceProfile";
import { getVoiceProfile } from "@/server/meetings/admin";

export const metadata = { title: "Settings" };

/** Settings ▸ Account pages (and Developer ▸ View as). /settings itself is My account; on phones it shows the nav. */
export default async function AccountSettingsPage({ params }: { params: Promise<{ section?: string[] }> }) {
  const { section = [] } = await params;
  if (section.length > 1) notFound();
  const page = section[0] ?? "account";
  const user = await getCurrentUser();
  // Account is always the signed-in person (updateProfile saves to them), also under "View as".
  const me = (await getBaseUser()) ?? user;

  if (page === "account") {
    const profile = <ProfileSettings key={me.id} name={me.name} jobTitle={me.jobTitle ?? ""} email={me.email} avatarUrl={avatarOf(me.settings)} />;
    if (me.role !== "guest") return profile;
    // Guests can't open General, so Leave organisation lives here for them.
    const [ws, email] = await Promise.all([getWorkspace(me.workspaceId), getSignedInEmail()]);
    const mine = email ? await memberships(email) : [];
    return (
      <div className="flex flex-col gap-10">
        {profile}
        <OrgDangerZone
          orgName={ws?.name ?? "this organisation"}
          isOwner={false}
          lastOwner={false}
          people={[]}
          counts={null}
          onlyOrg={!mine.some((r) => r.workspaceId !== me.workspaceId)}
          canExport={false}
        />
      </div>
    );
  }
  if (page === "preferences" || page === "notifications") {
    const ws = await getWorkspaceDefaults();
    const editor = (
      <SettingsEditor key={user.id} scope="me" only={page} initial={readSettings(user.settings, resolveSettings(DEFAULTS, ws, null))} workspace={ws} />
    );
    if (page === "notifications") return editor;
    return (
      <>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="settings-language" className="text-sm font-medium text-ink-2">
            Language
          </label>
          <select
            id="settings-language"
            disabled
            aria-describedby="settings-language-hint"
            className={cx(fieldClass, "h-8 w-56 border-line-input px-2 text-base")}
          >
            <option>English (India)</option>
          </select>
          <p id="settings-language-hint" className="text-sm text-ink-3">
            More languages later. The week start is under Tables &amp; formats.
          </p>
        </div>
        {editor}
      </>
    );
  }
  if (page === "sessions") {
    const rows = await listSessions();
    if (!rows.some((r) => r.current) && devAutologin()) {
      // Dev autologin has no session row: show this browser from the request so "This device" is always there.
      const d = parseUserAgent((await headers()).get("user-agent"));
      const now = new Date().toISOString();
      rows.unshift({ id: "dev-autologin", device: `${d.browser} on ${d.os}`, kind: d.kind, ip: null, signedInAt: now, lastActive: now, current: true });
    }
    return <SessionsList rows={rows} />;
  }
  if (page === "login-methods") {
    return (
      <section aria-label="Password and login methods" className="flex flex-col gap-3">
        <p className="text-sm text-ink-2">How you sign in to PBS. More ways to sign in are coming later; nothing to set up yet.</p>
        <dl className="divide-y divide-line border-y border-line text-sm">
          {["Password", "Google", "Passkeys"].map((m) => (
            <div key={m} className="flex items-center justify-between gap-4 py-3">
              <dt className="font-medium text-ink">{m}</dt>
              <dd className="text-ink-3">Coming later</dd>
            </div>
          ))}
        </dl>
      </section>
    );
  }
  if (page === "voice") {
    // The signed-in person's own profile (MT-21), never the "View as" one.
    const v = await getVoiceProfile(me);
    return <VoiceProfile key={me.id} profile={v.profile} serviceConfigured={v.serviceConfigured} consentText={v.consentText} guest={me.role === "guest"} />;
  }
  if (page === "view-as") {
    if (!viewAsAllowed()) notFound();
    const u = schema.users;
    const people = await db
      .select({ id: u.id, name: u.name, email: u.email })
      .from(u)
      .where(and(eq(u.workspaceId, me.workspaceId), eq(u.active, true), ne(u.id, me.id)))
      .orderBy(asc(u.name));
    return <ViewAsPicker people={people} current={(await getViewAs())?.id ?? null} />;
  }
  if (page === "organisation") redirect("/settings/organisation/general");
  notFound();
}
