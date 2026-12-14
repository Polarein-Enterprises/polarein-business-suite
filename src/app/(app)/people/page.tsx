import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { MemberList } from "@/components/people/MemberList";
import { db, schema } from "@/server/db";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "People" };

/** Everyone in the organisation. Select people and drag them onto a teamspace to add them. Invites and roles arrive with 7.6. */
export default async function PeoplePage() {
  const me = await getCurrentUser();
  const [people, teamspaces] = await Promise.all([
    db
      .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, jobTitle: schema.users.jobTitle, employeeId: schema.users.employeeId, active: schema.users.active })
      .from(schema.users)
      .where(eq(schema.users.workspaceId, me.workspaceId))
      .orderBy(asc(schema.users.name)),
    db
      .select({ id: schema.teamspaces.id, name: schema.teamspaces.name, iconEmoji: schema.teamspaces.iconEmoji, iconUrl: schema.teamspaces.iconUrl })
      .from(schema.teamspaceMembers)
      .innerJoin(schema.teamspaces, eq(schema.teamspaces.id, schema.teamspaceMembers.teamspaceId))
      .where(and(eq(schema.teamspaceMembers.userId, me.id), isNull(schema.teamspaces.archivedAt)))
      .orderBy(sql`${schema.teamspaceMembers.sidebarPosition} collate "C"`),
  ]);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div className="flex items-baseline gap-3">
        <h1 className="text-title font-semibold">People</h1>
        <span className="num text-sm text-ink-3">{people.length}</span>
      </div>
      <MemberList people={people} teamspaces={teamspaces} meId={me.id} />
    </div>
  );
}
