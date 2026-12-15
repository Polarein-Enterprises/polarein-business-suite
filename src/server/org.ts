/*
 * What Settings ▸ Organisation shows (docs/organisation.md). Everything is read for the current user's workspace,
 * so switching organisation (the pbs_ws cookie) switches every list here. Not server-only, and `q` takes a
 * transaction, so src/server/org.db.test.ts can run them.
 */
import { and, asc, count, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { canManageOrg, readBilling, readOrg, type OrgRole } from "@/lib/org";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

type Q = Pick<typeof db, "select">;
type Who = Pick<CurrentUser, "id" | "workspaceId" | "role">;

const { users, teams, teamMembers, teamspaces, teamspaceMembers, workspaces } = schema;

/** General and Billing: the organisation's stored details plus its name, time zone and currency. */
export async function getOrgGeneral(user: Who, q: Q = db) {
  const [ws] = await q.select({ name: workspaces.name, settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
  const s = ws?.settings ?? {};
  return {
    name: ws?.name ?? "",
    timezone: typeof s["workspace.timezone"] === "string" ? (s["workspace.timezone"] as string) : "",
    currency: typeof s["tables.currency"] === "string" ? (s["tables.currency"] as string) : "",
    details: readOrg(s),
    billing: readBilling(s),
    canManage: canManageOrg(user.role),
  };
}
export type OrgGeneral = Awaited<ReturnType<typeof getOrgGeneral>>;

/** Teams with their member ids, and the organisation's people (not removed) with their team ids. */
export async function getOrgPeople(user: Who, q: Q = db) {
  const [people, teamRows, links] = await Promise.all([
    q
      .select({ id: users.id, name: users.name, email: users.email, jobTitle: users.jobTitle, employeeId: users.employeeId, role: users.role, active: users.active })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), isNull(users.removedAt)))
      .orderBy(asc(users.name)),
    q.select().from(teams).where(eq(teams.workspaceId, user.workspaceId)).orderBy(asc(teams.name)),
    q.select({ teamId: teamMembers.teamId, userId: teamMembers.userId }).from(teamMembers).innerJoin(teams, eq(teams.id, teamMembers.teamId)).where(eq(teams.workspaceId, user.workspaceId)),
  ]);
  const teamList = teamRows.map((t) => ({ id: t.id, name: t.name, description: t.description, leadUserId: t.leadUserId, color: t.color, emoji: t.emoji, memberIds: links.filter((l) => l.teamId === t.id).map((l) => l.userId) }));
  const chips = (userId: string) => teamList.filter((t) => t.memberIds.includes(userId)).map((t) => ({ id: t.id, name: t.name, color: t.color, emoji: t.emoji }));
  return {
    people: people.map((p) => ({ ...p, role: p.role as OrgRole, teams: chips(p.id) })),
    teams: teamList,
    canManage: canManageOrg(user.role),
  };
}
export type OrgPeople = Awaited<ReturnType<typeof getOrgPeople>>;
export type OrgTeam = OrgPeople["teams"][number];
export type OrgPerson = OrgPeople["people"][number];

/**
 * The organisation's teamspaces with member counts and owners. Admins see every one (archived too); others see
 * open ones and the ones they're in, as on Home.
 */
export async function getOrgTeamspaces(user: Who) {
  const admin = canManageOrg(user.role);
  const member = sql<boolean>`exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaces.id} and m.user_id = ${user.id})`;
  const rows = await db
    .select({ id: teamspaces.id, name: teamspaces.name, iconEmoji: teamspaces.iconEmoji, iconUrl: teamspaces.iconUrl, visibility: teamspaces.visibility, archivedAt: teamspaces.archivedAt, isMember: member })
    .from(teamspaces)
    .where(and(eq(teamspaces.workspaceId, user.workspaceId), admin ? undefined : and(isNull(teamspaces.archivedAt), or(eq(teamspaces.visibility, "open"), member))))
    .orderBy(asc(teamspaces.name));
  const ids = rows.map((r) => r.id);
  const [counts, owners] = ids.length
    ? await Promise.all([
        db.select({ id: teamspaceMembers.teamspaceId, n: count() }).from(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, ids)).groupBy(teamspaceMembers.teamspaceId),
        db
          .select({ id: teamspaceMembers.teamspaceId, name: users.name })
          .from(teamspaceMembers)
          .innerJoin(users, eq(users.id, teamspaceMembers.userId))
          .where(and(inArray(teamspaceMembers.teamspaceId, ids), eq(teamspaceMembers.role, "owner")))
          .orderBy(asc(users.name)),
      ])
    : [[], []];
  return {
    teamspaces: rows.map((r) => ({
      ...r,
      archived: r.archivedAt != null,
      archivedAt: undefined,
      members: counts.find((c) => c.id === r.id)?.n ?? 0,
      owners: owners.filter((o) => o.id === r.id).map((o) => o.name),
    })),
    canManage: admin,
  };
}
export type OrgTeamspace = Awaited<ReturnType<typeof getOrgTeamspaces>>["teamspaces"][number];
