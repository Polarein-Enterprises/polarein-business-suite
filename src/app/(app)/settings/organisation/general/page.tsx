import { and, asc, count, eq, isNull } from "drizzle-orm";
import { NextIntlClientProvider } from "next-intl";
import { GeneralDefaults } from "@/components/settings/GeneralDefaults";
import { OrgDangerZone } from "@/components/settings/org/OrgDangerZone";
import { OrgAnalyticsToggle } from "@/components/settings/org/OrgAnalyticsToggle";
import { OrgGeneralForm } from "@/components/settings/org/OrgGeneralForm";
import { memberships } from "@/server/auth";
import { db, schema } from "@/server/db";
import { areaMessages } from "@/i18n/request";
import { listLanguages } from "@/i18n/translator";
import { MAX_UPLOAD_CEILING_MB } from "@/lib/files";
import { resolveUserLocale } from "@/lib/format";
import { getWorkspaceGeneralSettings } from "@/server/general/general-settings-actions";
import { tracksViews } from "@/lib/page-events";
import { getOrgGeneral, getOrgPeople } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";
import { orgCounts } from "@/server/org-lifecycle";
import { getSignedInEmail } from "@/server/session";
import { TRASH_GRACE_DAYS } from "../../../../../../server/trash-retention";

export const metadata = { title: "Organisation" };

export default async function OrgGeneralPage() {
  const user = await orgPageUser("general");
  const isOwner = user.role === "owner";
  const { users } = schema;
  const [org, [owners], people, counts, mine, [ws]] = await Promise.all([
    getOrgGeneral(user),
    db.select({ n: count() }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.role, "owner"), eq(users.active, true))),
    isOwner ? getOrgPeople(user).then((r) => r.people) : [],
    isOwner ? orgCounts(user.workspaceId) : null,
    getSignedInEmail().then((e) => (e ? memberships(e) : [])),
    db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, user.workspaceId)),
  ]);
  // 7.8 GP-12: the defaults only owners and admins set.
  const { teamspaces } = schema;
  const defaults = org.canManage
    ? await Promise.all([
        getWorkspaceGeneralSettings(),
        db.select({ id: teamspaces.id, name: teamspaces.name }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt))).orderBy(asc(teamspaces.name)),
      ])
    : null;
  return (
    <div className="flex flex-col gap-10">
      {/* key: a fresh form per organisation, so switching never shows the last one's values (not per save: autosave keeps focus). */}
      <OrgGeneralForm key={user.workspaceId} org={org} />
      {defaults ? (
        <NextIntlClientProvider messages={await areaMessages("generalSettings")}>
          <GeneralDefaults
            key={user.workspaceId}
            general={defaults[0].general}
            language={String(defaults[0].stored["workspace.language"] ?? "")}
            maxUploadMb={defaults[0].maxUploadMb}
            maxUploadCeiling={MAX_UPLOAD_CEILING_MB}
            trashFrom={defaults[0].trashFrom}
            graceDays={TRASH_GRACE_DAYS}
            languages={listLanguages().filter((l) => !defaults[0].general["workspace.languagesOff"].includes(l.code))}
            teamspaces={defaults[1]}
            locale={resolveUserLocale(user.settings, ws?.settings)}
          />
        </NextIntlClientProvider>
      ) : null}
      <OrgAnalyticsToggle initial={tracksViews(ws?.settings)} canManage={org.canManage} />
      <OrgDangerZone
        orgName={org.name}
        isOwner={isOwner}
        lastOwner={isOwner && owners.n <= 1}
        people={people}
        counts={counts}
        onlyOrg={!mine.some((r) => r.workspaceId !== user.workspaceId)}
        canExport={org.canManage}
      />
    </div>
  );
}
