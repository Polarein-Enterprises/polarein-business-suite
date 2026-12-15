import { and, count, eq } from "drizzle-orm";
import { OrgDangerZone } from "@/components/settings/org/OrgDangerZone";
import { OrgAnalyticsToggle } from "@/components/settings/org/OrgAnalyticsToggle";
import { OrgGeneralForm } from "@/components/settings/org/OrgGeneralForm";
import { memberships } from "@/server/auth";
import { db, schema } from "@/server/db";
import { tracksViews } from "@/lib/page-events";
import { getOrgGeneral, getOrgPeople } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";
import { orgCounts } from "@/server/org-lifecycle";
import { getSignedInEmail } from "@/server/session";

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
  return (
    <div className="flex flex-col gap-10">
      {/* key: a fresh form per organisation, so switching never shows the last one's values (not per save: autosave keeps focus). */}
      <OrgGeneralForm key={user.workspaceId} org={org} />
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
