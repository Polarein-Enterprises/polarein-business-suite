/*
 * Organisation roles on teamspaces against the database (docs/org-settings-spec.md items 13, 17, 21, 22). Rules
 * in src/lib/access.ts and src/lib/org-security.ts. Not server-only, and `q` takes a transaction, so
 * src/server/guest-access.db.test.ts can run them.
 */
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { canManageTeamspace, MANAGE_TEAMSPACE_ONLY } from "@/lib/access";
import { hasCapability } from "./capabilities";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

type Q = Pick<typeof db, "select">;
type Who = Pick<CurrentUser, "id" | "workspaceId" | "role">;
const { teamspaces, teamspaceMembers, teams, teamMembers, users } = schema;

/** SQL condition: a teamspace this person sees listed (Home, Settings): theirs, plus open ones unless they're a guest (seesTeamspace). */
export function listsTeamspace(user: Who) {
  const member = sql<boolean>`exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaces.id} and m.user_id = ${user.id})`;
  return user.role === "guest" ? member : or(eq(teamspaces.visibility, "open"), member)!;
}

/** Ids of the live teamspaces in the person's organisation they see listed. */
export async function listedTeamspaceIds(user: Who, q: Q = db) {
  const rows = await q.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), listsTeamspace(user)));
  return rows.map((r) => r.id);
}

/** Why this person can't create a teamspace in their organisation (Security ▸ Who can create teamspaces), or null. */
export async function createTeamspaceError(user: Who, q: Q = db) {
  if (user.role === "guest") return "Guests can't create teamspaces.";
  return (await hasCapability(user, "create_teamspaces", q)) ? null : "Only organisation owners and admins can create teamspaces here.";
}

/**
 * Why this person can't change the teamspace, or null. Teamspace owners and organisation owners/admins can. A Member's
 * custom role (manage_teamspace_settings) counts for SETTINGS only; `people` (adding, removing or re-roling people,
 * answering join requests) keeps the old gate, so a role can't be used to join a private teamspace.
 */
export async function manageTeamspaceError(user: Who, teamspaceId: string, q: Q = db, people = false) {
  const [t] = await q
    .select({ role: teamspaceMembers.role })
    .from(teamspaces)
    .leftJoin(teamspaceMembers, and(eq(teamspaceMembers.teamspaceId, teamspaces.id), eq(teamspaceMembers.userId, user.id)))
    .where(and(eq(teamspaces.id, teamspaceId), eq(teamspaces.workspaceId, user.workspaceId)));
  if (!t) return "That teamspace doesn't exist.";
  if (canManageTeamspace(user.role, t.role)) return null;
  if (people) return MANAGE_TEAMSPACE_ONLY;
  return (await hasCapability(user, "manage_teamspace_settings", q)) ? null : MANAGE_TEAMSPACE_ONLY; // 7.6 AC-20: a Member's custom role adds this
}

/** Active people of one of the organisation's teams who aren't in the teamspace yet; guests are left out (add them one by one). */
export async function teamJoiners(user: Who, teamspaceId: string, teamId: string, q: Q = db) {
  const [team] = await q.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.workspaceId, user.workspaceId)));
  if (!team) return null;
  const rows = await q
    .select({ id: users.id })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(
        eq(teamMembers.teamId, team.id),
        eq(users.workspaceId, user.workspaceId),
        eq(users.active, true),
        isNull(users.removedAt),
        ne(users.role, "guest"),
        sql`not exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaceId} and m.user_id = ${users.id})`,
      ),
    );
  return rows.map((r) => r.id);
}

/** The organisation's teams with how many of their people could still join this teamspace (the Add people team picker). */
export async function teamsForTeamspace(user: Who, teamspaceId: string, q: Q = db) {
  const list = await q.select({ id: teams.id, name: teams.name, emoji: teams.emoji }).from(teams).where(eq(teams.workspaceId, user.workspaceId)).orderBy(teams.name);
  if (!list.length) return [];
  const counts = await q
    .select({ id: teamMembers.teamId, n: sql<number>`count(*)::int` })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(
      and(
        inArray(teamMembers.teamId, list.map((t) => t.id)),
        eq(users.active, true),
        isNull(users.removedAt),
        ne(users.role, "guest"),
        sql`not exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaceId} and m.user_id = ${users.id})`,
      ),
    )
    .groupBy(teamMembers.teamId);
  const n = new Map(counts.map((c) => [c.id, c.n]));
  return list.map((t) => ({ ...t, joiners: n.get(t.id) ?? 0 }));
}
