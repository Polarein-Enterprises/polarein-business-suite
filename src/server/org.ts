/*
 * Settings ▸ Organisation (docs/organisation.md, docs/org-settings-spec.md): what its pages show, and the people
 * changes that the tests drive directly (invite, default teamspaces). Everything is for the current user's
 * workspace, so switching organisation (the pbs_ws cookie) switches every list here. Not server-only, and `q`
 * takes a transaction, so src/server/org*.db.test.ts can run them. Refusals throw OrgRefusal; the server actions
 * (org-actions.ts) turn them into { ok: false, error }.
 */
import { refusalDigest } from "../lib/refusal";
import { and, asc, count, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { canManageOrg, readBilling, readOrg, type OrgRole } from "@/lib/org";
import { isInviteEmail, MAX_INVITES, type InviteResult } from "@/lib/org-invite";
import { readSecurity } from "@/lib/org-security";
import { hasCapability } from "./capabilities";
import { db, schema } from "./db";
import { recordInvitations } from "./general/invitations";
import type { CurrentUser } from "./session";

type Q = Pick<typeof db, "select">;
type W = Pick<typeof db, "select" | "insert" | "update" | "delete">;
type Who = Pick<CurrentUser, "id" | "workspaceId" | "role">;

const { users, teams, teamMembers, teamspaces, teamspaceMembers, workspaces, auditLog } = schema;

export class OrgRefusal extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
}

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

async function security(workspaceId: string, q: Q) {
  const [ws] = await q.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return readSecurity(ws?.settings);
}

/**
 * Teams with their member ids, and the organisation's people (not removed) with their team ids; guests also with
 * the teamspaces they're in. Members (not owners or admins) don't get the emails of deactivated people.
 */
export async function getOrgPeople(user: Who, q: Q = db) {
  const [people, teamRows, links, guestIn, sec] = await Promise.all([
    q
      .select({ id: users.id, name: users.name, email: users.email, jobTitle: users.jobTitle, employeeId: users.employeeId, role: users.role, active: users.active })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), isNull(users.removedAt)))
      .orderBy(asc(users.name)),
    q.select().from(teams).where(eq(teams.workspaceId, user.workspaceId)).orderBy(asc(teams.name)),
    q.select({ teamId: teamMembers.teamId, userId: teamMembers.userId }).from(teamMembers).innerJoin(teams, eq(teams.id, teamMembers.teamId)).where(eq(teams.workspaceId, user.workspaceId)),
    q
      .select({ userId: teamspaceMembers.userId, id: teamspaces.id, name: teamspaces.name })
      .from(teamspaceMembers)
      .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
      .innerJoin(users, eq(users.id, teamspaceMembers.userId))
      .where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), eq(users.role, "guest")))
      .orderBy(asc(teamspaces.name)),
    security(user.workspaceId, q),
  ]);
  const admin = canManageOrg(user.role);
  // 7.6 AC-1: what an admin needs to restore someone or move a leaver's pages.
  const [removed, spaces] = admin
    ? await Promise.all([
        q.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(users).where(and(eq(users.workspaceId, user.workspaceId), isNotNull(users.removedAt))).orderBy(asc(users.name)),
        q.select({ id: teamspaces.id, name: teamspaces.name }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt))).orderBy(asc(teamspaces.name)),
      ])
    : [[], []];
  const teamList = teamRows.map((t) => ({ id: t.id, name: t.name, kind: t.kind as "members" | "clients", description: t.description, leadUserId: t.leadUserId, color: t.color, emoji: t.emoji, memberIds: links.filter((l) => l.teamId === t.id).map((l) => l.userId) }));
  const chips = (userId: string) => teamList.filter((t) => t.memberIds.includes(userId)).map((t) => ({ id: t.id, name: t.name, color: t.color, emoji: t.emoji }));
  return {
    people: people.map((p) => ({
      ...p,
      email: admin || p.active ? p.email : "",
      role: p.role as OrgRole,
      teams: chips(p.id),
      teamspaces: guestIn.filter((g) => g.userId === p.id).map((g) => ({ id: g.id, name: g.name })),
    })),
    teams: teamList,
    removed: removed.map((r) => ({ ...r, role: r.role as OrgRole })),
    liveTeamspaces: spaces,
    canManage: admin,
    /** Teams tab: owners and admins, or a Member whose custom role adds manage_teams (saveTeam/deleteTeam gate). */
    canManageTeams: await hasCapability(user, "manage_teams", q),
    allowGuests: sec.allowGuests,
    canInvite: await hasCapability(user, "invite", q),
  };
}
export type OrgPeople = Awaited<ReturnType<typeof getOrgPeople>>;
export type OrgTeam = OrgPeople["teams"][number];
export type OrgPerson = OrgPeople["people"][number];

/**
 * The organisation's teamspaces with member counts and owners. Admins see every one (archived too); others see
 * open ones and the ones they're in, as on Home.
 */
export async function getOrgTeamspaces(user: Who, q: Q = db) {
  const admin = canManageOrg(user.role);
  const member = sql<boolean>`exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaces.id} and m.user_id = ${user.id})`;
  const [rows, sec] = await Promise.all([
    q
      .select({
        id: teamspaces.id,
        name: teamspaces.name,
        iconEmoji: teamspaces.iconEmoji,
        iconUrl: teamspaces.iconUrl,
        visibility: teamspaces.visibility,
        archivedAt: teamspaces.archivedAt,
        isDefault: teamspaces.isDefault,
        createdAt: teamspaces.createdAt,
        isMember: member,
      })
      .from(teamspaces)
      .where(and(eq(teamspaces.workspaceId, user.workspaceId), admin ? undefined : and(isNull(teamspaces.archivedAt), or(eq(teamspaces.visibility, "open"), member))))
      .orderBy(asc(teamspaces.name)),
    security(user.workspaceId, q),
  ]);
  const ids = rows.map((r) => r.id);
  const [counts, owners, eligible] = await Promise.all([
    ids.length ? q.select({ id: teamspaceMembers.teamspaceId, n: count() }).from(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, ids)).groupBy(teamspaceMembers.teamspaceId) : [],
    ids.length
      ? q
          .select({ id: teamspaceMembers.teamspaceId, name: users.name })
          .from(teamspaceMembers)
          .innerJoin(users, eq(users.id, teamspaceMembers.userId))
          .where(and(inArray(teamspaceMembers.teamspaceId, ids), eq(teamspaceMembers.role, "owner")))
          .orderBy(asc(users.name))
      : [],
    q.select({ n: count() }).from(users).where(defaultEligible(user.workspaceId)),
  ]);
  return {
    teamspaces: rows.map((r) => ({
      ...r,
      archived: r.archivedAt != null,
      archivedAt: undefined,
      members: counts.find((c) => c.id === r.id)?.n ?? 0,
      owners: owners.filter((o) => o.id === r.id).map((o) => o.name),
    })),
    canManage: admin,
    canCreate: await hasCapability(user, "create_teamspaces", q),
    /** Active, non-guest people: who joins a teamspace when it becomes a default one. */
    memberCount: eligible[0]?.n ?? 0,
  };
}
export type OrgTeamspace = Awaited<ReturnType<typeof getOrgTeamspaces>>["teamspaces"][number];

/* People changes ---------------------------------------------------------------------------------------------- */

/** Who joins default teamspaces: active, not removed, not guests. */
const defaultEligible = (workspaceId: string) => and(eq(users.workspaceId, workspaceId), eq(users.active, true), isNull(users.removedAt), sql`${users.role} <> 'guest'`);

/** Adds each person to each teamspace as a member (existing memberships stay as they are), at the end of their sidebar. */
async function joinTeamspaces(q: W, userIds: string[], teamspaceIds: string[]) {
  if (!userIds.length || !teamspaceIds.length) return;
  const last = await q
    .select({ userId: teamspaceMembers.userId, p: sql<string>`max(${teamspaceMembers.sidebarPosition} collate "C")` })
    .from(teamspaceMembers)
    .where(inArray(teamspaceMembers.userId, userIds))
    .groupBy(teamspaceMembers.userId);
  const lastOf = new Map(last.map((r) => [r.userId, r.p]));
  const values = userIds.flatMap((userId) => {
    let p = lastOf.get(userId) ?? null;
    return teamspaceIds.map((teamspaceId) => ({ teamspaceId, userId, role: "member" as const, sidebarPosition: (p = generateKeyBetween(p, null)) }));
  });
  await q.insert(teamspaceMembers).values(values).onConflictDoNothing();
}

/** Puts these people (non-guests only) into every live default teamspace of the organisation: invite, reactivate, guest → member. */
export async function joinDefaultTeamspaces(workspaceId: string, userIds: string[], q: W = db) {
  if (!userIds.length) return;
  const [people, defaults] = await Promise.all([
    q.select({ id: users.id }).from(users).where(and(inArray(users.id, userIds), defaultEligible(workspaceId))),
    q.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, workspaceId), eq(teamspaces.isDefault, true), isNull(teamspaces.archivedAt))),
  ]);
  await joinTeamspaces(
    q,
    people.map((p) => p.id),
    defaults.map((d) => d.id),
  );
}

/** What the invite dialog offers this person: whether they may invite, the roles, teams (admins only) and live teamspaces they can see. */
export async function inviteOptions(user: Who, q: Q = db) {
  const sec = await security(user.workspaceId, q);
  const admin = canManageOrg(user.role);
  const member = sql`exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaces.id} and m.user_id = ${user.id})`;
  const [teamRows, spaces] = await Promise.all([
    admin ? q.select({ id: teams.id, name: teams.name, color: teams.color, emoji: teams.emoji, kind: teams.kind }).from(teams).where(eq(teams.workspaceId, user.workspaceId)).orderBy(asc(teams.name)) : [],
    user.role === "guest" ? [] : q // guests are told no teamspace names
      .select({ id: teamspaces.id, name: teamspaces.name, iconEmoji: teamspaces.iconEmoji, iconUrl: teamspaces.iconUrl, isDefault: teamspaces.isDefault })
      .from(teamspaces)
      .where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), admin ? undefined : or(eq(teamspaces.visibility, "open"), member)))
      .orderBy(asc(teamspaces.name)),
  ]);
  const roles: OrgRole[] = [...(admin ? (["member", "admin"] as const) : (["member"] as const)), ...(sec.allowGuests ? (["guest"] as const) : [])];
  return { canInvite: await hasCapability(user, "invite", q), allowGuests: sec.allowGuests, roles, teams: teamRows, teamspaces: spaces };
}
export type InviteOptions = Awaited<ReturnType<typeof inviteOptions>>;

/** Guests and clients belong in clients groups; a members group is for members. */
export const GUEST_IN_MEMBERS_TEAM = "Guests and clients can only be added to a clients group.";

export type InviteInput = { emails: string[]; role: OrgRole; teamIds: string[]; teamspaceIds: string[] };

/**
 * Guests belong in clients groups only and everyone else in members groups only (7.6): drops the memberships of the
 * wrong kind when a person's role is on the other side of that line. Returns how many.
 */
export async function leaveTeamsAcrossGuestLine(q: W, workspaceId: string, userId: string, guest: boolean) {
  const wrong = q.select({ id: teams.id }).from(teams).where(and(eq(teams.workspaceId, workspaceId), eq(teams.kind, guest ? "members" : "clients")));
  return (await q.delete(teamMembers).where(and(eq(teamMembers.userId, userId), inArray(teamMembers.teamId, wrong))).returning({ teamId: teamMembers.teamId })).length;
}

/**
 * Invites people (docs/org-settings-spec.md §2.4): a users row each (a removed one comes back), the chosen teams and
 * teamspaces plus every default teamspace, one audit row each. Run it in a transaction; the caller sends the
 * sign-in links afterwards. Returns one line per email.
 */
export async function inviteInto(user: Who, input: InviteInput, q: W): Promise<InviteResult[]> {
  const opts = await inviteOptions(user, q);
  if (!opts.canInvite)
    throw new OrgRefusal(user.role === "guest" ? "Guests can't invite people." : "Only owners and admins can invite people here. An owner can change this in Security.");
  if (input.role === "owner") {
    if (user.role !== "owner") throw new OrgRefusal("Only owners can make someone owner.");
  } else if (input.role === "guest" && !opts.allowGuests) throw new OrgRefusal("Guests are turned off for this organisation. An owner can turn them on in Security.");
  else if (input.role === "admin" && !canManageOrg(user.role)) throw new OrgRefusal("Only owners and admins can invite admins.");
  if (input.emails.length > MAX_INVITES) throw new OrgRefusal(`Invite up to ${MAX_INVITES} people at a time.`);
  const teamIds = [...new Set(input.teamIds)];
  const chosen = [...new Set(input.teamspaceIds)];
  if (teamIds.some((id) => !opts.teams.some((t) => t.id === id))) throw new OrgRefusal(canManageOrg(user.role) ? "Pick teams from this organisation." : "Only owners and admins can add people to teams.");
  if (input.role === "guest" && teamIds.some((id) => opts.teams.find((t) => t.id === id)?.kind === "members")) throw new OrgRefusal(GUEST_IN_MEMBERS_TEAM);
  if (chosen.some((id) => !opts.teamspaces.some((t) => t.id === id))) throw new OrgRefusal("Pick teamspaces you can see in this organisation.");

  const results: InviteResult[] = [];
  const joined: string[] = [];
  for (const raw of [...new Set(input.emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]) {
    if (!isInviteEmail(raw)) {
      results.push({ email: raw, status: "invalid" });
      continue;
    }
    const email = raw;
    const [existing] = await q.select({ id: users.id, active: users.active, removedAt: users.removedAt, role: users.role }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.email, email)));
    let id: string;
    if (!existing) {
      const [row] = await q.insert(users).values({ workspaceId: user.workspaceId, email, name: email.split("@")[0], role: input.role }).onConflictDoNothing().returning({ id: users.id });
      if (!row) {
        results.push({ email, status: "member" }); // invited by someone else a moment ago
        continue;
      }
      id = row.id;
    } else if (!existing.removedAt && existing.active) {
      results.push({ email, status: "member" });
      continue;
    } else if (!canManageOrg(user.role) || (existing.role === "owner" && user.role !== "owner")) {
      // Deactivated or removed: bringing them back is an admin's call (and an owner's, for an owner).
      results.push({ email, status: "deactivated" });
      continue;
    } else {
      id = existing.id;
      await q.update(users).set({ active: true, removedAt: null, role: input.role, customRoleId: null }).where(eq(users.id, id));
    }
    joined.push(id);
    await leaveTeamsAcrossGuestLine(q, user.workspaceId, id, input.role === "guest"); // someone coming back in another role
    if (teamIds.length) await q.insert(teamMembers).values(teamIds.map((teamId) => ({ teamId, userId: id }))).onConflictDoNothing();
    await q.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "org.invite", detail: { email, role: input.role, teamIds, teamspaceIds: chosen } });
    results.push({ email, status: "invited" });
  }
  await joinTeamspaces(q, joined, chosen);
  await joinDefaultTeamspaces(user.workspaceId, joined, q);
  const outside = await recordInvitations(user, joined, { role: input.role, teamspaceIds: chosen }, q); // 7.8 GP-6
  if (outside) throw new OrgRefusal(outside);
  return results;
}

/**
 * Default teamspace on or off (owners and admins). On: it becomes Open and every active non-guest person joins as a
 * member. Off: nobody is removed. Audited.
 */
export async function setDefaultIn(user: Who, teamspaceId: string, on: boolean, q: W) {
  if (!canManageOrg(user.role)) throw new OrgRefusal("Only organisation owners and admins can change this.");
  const [ts] = await q.select({ archivedAt: teamspaces.archivedAt }).from(teamspaces).where(and(eq(teamspaces.id, teamspaceId), eq(teamspaces.workspaceId, user.workspaceId)));
  if (!ts) throw new OrgRefusal("This teamspace doesn't exist in this organisation.");
  if (on && ts.archivedAt) throw new OrgRefusal("Restore this teamspace before making it a default.");
  await q
    .update(teamspaces)
    .set({ isDefault: on, ...(on ? { visibility: "open" as const } : {}), updatedAt: new Date() })
    .where(eq(teamspaces.id, teamspaceId));
  if (on) {
    const people = await q.select({ id: users.id }).from(users).where(defaultEligible(user.workspaceId));
    await joinTeamspaces(
      q,
      people.map((p) => p.id),
      [teamspaceId],
    );
  }
  await q.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "org.teamspace.default", detail: { teamspaceId, on } });
}
