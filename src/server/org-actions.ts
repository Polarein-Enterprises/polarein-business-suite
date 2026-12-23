"use server";
/*
 * Settings ▸ Organisation (docs/organisation.md). Every change: who is asking (owners and admins only, checked here),
 * validate with zod, change the current workspace only, refresh the app shell. Errors come back as { ok: false, error }.
 */
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { z } from "zod";
import { canManageOrg, ORG_ROLES, orgMemberError, TEAM_COLORS, type OrgRole } from "@/lib/org";
import { MAX_INVITES, type InviteResult } from "@/lib/org-invite";
import { readSecurity } from "@/lib/org-security";
import { isIconEmojiValue } from "@/lib/teamspace-icon";
import { normalizeEmail } from "@/lib/auth";
import { issueSignInLink, type SignInLinkResult } from "./sign-in-link";
import { db, schema } from "./db";
import { rehome } from "./page-tree";
import { lockRows } from "./table-engine";
import { leaveTeamsAcrossGuestLine, GUEST_IN_MEMBERS_TEAM, inviteInto, inviteOptions, joinDefaultTeamspaces, OrgRefusal, setDefaultIn } from "./org";
import { audit, requireAdmin, requireCapability, run } from "./org-run";
import { writeAudit } from "./audit";
import { AppError } from "./pages";
import { getCurrentUser } from "./session";
import { handleUserRemoved } from "./user-removed";

const { users, workspaces, teams, teamMembers, teamspaces, auditLog, pageShares, pages } = schema;
export type { OrgResult } from "./org-run";

/* Members ------------------------------------------------------------------------------------------------------ */

const role = z.enum(ORG_ROLES);
const uuids = z.array(z.uuid()).max(200).default([]);
const inviteSchema = z.object({
  emails: z.array(z.string().max(320)).min(1, "Enter at least one email.").max(MAX_INVITES, `Invite up to ${MAX_INVITES} people at a time.`),
  role: role.default("member"),
  teamIds: uuids,
  teamspaceIds: uuids,
});

/** org.ts refuses with OrgRefusal (it can't import pages.ts, which is server-only); run() shows AppErrors. */
const refusal = (e: unknown): never => {
  throw e instanceof OrgRefusal ? new AppError("FORBIDDEN", e.message) : e;
};

/** What the invite dialog offers the signed-in person (InviteDialogHost loads it when the dialog opens). */
export async function getInviteOptions() {
  return inviteOptions(await getCurrentUser());
}

const LINK_NOT_SENT: Partial<Record<SignInLinkResult["status"], string>> = {
  failed: "the email couldn't be delivered. They can ask for a link on the sign-in page.",
  no_mailer: "email sign-in isn't set up on this server. Ask your administrator (docs/sign-in.md).",
  no_origin: "APP_URL isn't set on this server. Ask your administrator.",
  slow_down: "too many sign-in emails for this address just now. They can ask for a link on the sign-in page in a minute.",
};

/**
 * Invite by email (inviteInto in org.ts has the rules), then the usual sign-in link for each one invited (emailed
 * when Email is set up; in development, printed in the server log). One result line per email.
 */
export async function inviteMembers(input: z.input<typeof inviteSchema>): Promise<{ ok: true; results: InviteResult[] } | { ok: false; error: string }> {
  let results: InviteResult[] = [];
  const r = await run(async () => {
    const user = await getCurrentUser();
    const v = inviteSchema.parse(input);
    results = await db.transaction((tx) => inviteInto(user, v, tx)).catch(refusal);
    for (const line of results) {
      if (line.status !== "invited") continue;
      // The real outcome, shown only to the signed-in inviter (the public login form gets one generic reply).
      const { status } = await issueSignInLink(normalizeEmail(line.email));
      const why = LINK_NOT_SENT[status];
      if (why) line.note = `The sign-in link wasn't sent: ${why}`;
    }
  });
  return r.ok ? { ok: true, results } : r;
}

type Change = OrgRole | "deactivate" | "remove" | "activate" | "restore";

/** One member change under a lock on the organisation's people, so two changes at once can't leave it without an owner. */
async function changeMember(userId: string, change: Change, moveTo?: string | null) {
  const user = await requireAdmin();
  const id = z.uuid().parse(userId);
  let moved: { teamspaceId: string; pages: number } | null = null;
  await db.transaction(async (tx) => {
    // Pages are about to move: the row lock comes before the people lock (whoever adds a row holds it and then keys into users).
    if (change === "remove" && moveTo) await lockRows(tx, user.workspaceId);
    const rows = await tx
      .select({ id: users.id, role: users.role, active: users.active, name: users.name, removedAt: users.removedAt })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), change === "restore" ? or(isNull(users.removedAt), eq(users.id, id)) : isNull(users.removedAt)))
      .for("update");
    const target = rows.find((r) => r.id === id);
    if (!target) throw new AppError("NOT_FOUND", "That person isn't in this organisation.");
    const owners = rows.filter((r) => r.role === "owner" && r.active).length;
    if (change === "restore" && !target.removedAt) return;
    // Restoring is judged like reactivating: an owner's account is an owner's to bring back.
    const err = orgMemberError({ actor: user.role, target: target.role, self: id === user.id, change: change === "restore" ? "activate" : change, owners: target.active ? owners : owners + 1 });
    if (err) throw new AppError("FORBIDDEN", err);
    if ((change === "guest" && target.role !== "guest") || ((change === "restore" || change === "activate") && target.role === "guest")) {
      const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
      if (!readSecurity(ws?.settings).allowGuests) throw new AppError("FORBIDDEN", "Guests are turned off for this organisation. An owner can turn them on in Security.");
    }
    if (change === "restore") await tx.update(users).set({ active: true, removedAt: null }).where(eq(users.id, id));
    else if (change === "activate" || change === "deactivate") await tx.update(users).set({ active: change === "activate" }).where(eq(users.id, id));
    else if (change === "remove") {
      // Their pages stay where they are; nothing is reassigned. A teamspace they solely own keeps them as owner.
      await tx.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, id));
      await tx.delete(teamMembers).where(eq(teamMembers.userId, id));
      await tx.execute(sql`delete from teamspace_members m where m.user_id = ${id} and not (m.role = 'owner' and (select count(*) from teamspace_members o where o.teamspace_id = m.teamspace_id and o.role = 'owner') = 1)`);
      if (moveTo) moved = { teamspaceId: moveTo, pages: await movePrivatePages(tx, user.workspaceId, id, moveTo) };
    } else await tx.update(users).set({ role: change, customRoleId: null }).where(eq(users.id, id)); // a custom role is for Members only
    // Across the guest line, the teams of the other kind are left: a team share would otherwise keep reaching them at the wrong level.
    if ((change === "guest" && target.role !== "guest") || (target.role === "guest" && (change === "member" || change === "admin" || change === "owner"))) {
      const left = await leaveTeamsAcrossGuestLine(tx, user.workspaceId, id, change === "guest");
      if (left && change === "guest") await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "org.member.teams_left", targetType: "user", targetId: id, targetLabel: target.name, detail: { teams: left } });
    }
    // Reactivated, or a guest made a member: into every default teamspace (joinDefaultTeamspaces skips guests).
    if (change === "activate" || change === "restore" || (target.role === "guest" && change !== "guest" && change !== "remove" && change !== "deactivate")) await joinDefaultTeamspaces(user.workspaceId, [id], tx);
    await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "org.member", detail: { userId: id, change } });
    // 7.6 AC-17: the PRD's own line, with names copied so it still reads after the person is gone.
    if (change === "restore") await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "user.restored", targetType: "user", targetId: id, targetLabel: target.name });
    if (change === "remove" || change === "deactivate") await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: change === "remove" ? "user.removed" : "user.deactivated", targetType: "user", targetId: id, targetLabel: target.name, ...(moved ? { detail: { movedPagesTo: moved.teamspaceId, pages: moved.pages } } : {}) });
  });
  // 7.6 AC-15: after the commit, so the collab recheck sees it: revoke their Google connection and close their open sockets.
  if (change === "remove" || change === "deactivate") await handleUserRemoved(user.workspaceId, id);
}

export async function setMemberRole(userId: string, next: OrgRole) {
  return run(async () => {
    const out = await changeMember(userId, role.parse(next));
    // Open documents are checked again at once, not at the next pass (server/access-recheck.ts).
    await db.execute(sql`select pg_notify('pbs_access_changed', ${userId})`).catch((e) => console.error("[role] notify", e instanceof Error ? e.message : e));
    return out;
  });
}
export async function setMemberActive(userId: string, active: boolean) {
  return run(() => changeMember(userId, active ? "activate" : "deactivate"));
}
/** Removes someone from the organisation: hidden from Members and People, out of its teams and teamspaces. */
export async function removeMember(userId: string, moveTo?: string | null) {
  return run(() => changeMember(userId, "remove", moveTo ? z.uuid().parse(moveTo) : null));
}
/** 7.6: "Restore access" on a removed person. Teams and teamspaces they were taken out of stay left. */
export async function restoreMember(userId: string) {
  return run(() => changeMember(userId, "restore"));
}

/**
 * The leaver's My pages (and everything under them) become the teamspace's, at the end of its page list. Meetings stay
 * theirs: moving a meeting's page would open invitees-only notes to the whole teamspace. Returns how many pages moved.
 */
async function movePrivatePages(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], workspaceId: string, ownerId: string, teamspaceId: string) {
  const [space] = await tx.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.id, teamspaceId), eq(teamspaces.workspaceId, workspaceId), isNull(teamspaces.archivedAt)));
  if (!space) throw new AppError("VALIDATION", "Pick a teamspace from this organisation.");
  const mine = and(eq(pages.workspaceId, workspaceId), isNull(pages.teamspaceId), eq(pages.ownerId, ownerId), ne(pages.kind, "meeting"));
  const tops = await tx.select({ id: pages.id }).from(pages).where(and(mine, isNull(pages.parentId), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C"`);
  if (!tops.length) return 0;
  const [last] = await tx.select({ p: pages.position }).from(pages).where(and(eq(pages.teamspaceId, teamspaceId), isNull(pages.parentId))).orderBy(sql`${pages.position} collate "C" desc`).limit(1);
  let position = last?.p ?? null;
  let moved = 0;
  for (const t of tops) {
    position = generateKeyBetween(position, null);
    await tx.update(pages).set({ position }).where(eq(pages.id, t.id));
    moved += await rehome(tx, { workspaceId, pageId: t.id, home: { teamspaceId, ownerId: null } });
  }
  return moved;
}

/* Teams --------------------------------------------------------------------------------------------------------- */

const teamSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Give the team a name.").max(60, "Keep the team name to 60 characters."),
  description: z.string().trim().max(500, "Keep the description to 500 characters.").transform((s) => s || null).nullable().default(null),
  leadUserId: z.uuid().nullable().default(null),
  color: z.enum(TEAM_COLORS).default("gray"),
  emoji: z.string().refine(isIconEmojiValue, "Pick an emoji.").nullable().default(null),
  memberIds: z.array(z.uuid()).max(1000).default([]),
  /** 7.6 AC-4: chosen when the team is made, fixed after. A clients team holds only guests, a members team none. */
  kind: z.enum(["members", "clients"]).default("members"),
});

/** Creates or edits a team and replaces its members. The lead and members must be people in this organisation. */
export async function saveTeam(input: z.input<typeof teamSchema>) {
  return run(async () => {
    const user = await requireCapability("manage_teams");
    const v = teamSchema.parse(input);
    const ids = [...new Set([...v.memberIds, ...(v.leadUserId ? [v.leadUserId] : [])])];
    let found: { id: string; role: string }[] = [];
    if (ids.length) {
      found = await db.select({ id: users.id, role: users.role }).from(users).where(and(eq(users.workspaceId, user.workspaceId), isNull(users.removedAt), inArray(users.id, ids)));
      if (found.length !== ids.length) throw new AppError("VALIDATION", "Pick people from this organisation.");
    }
    await db.transaction(async (tx) => {
      const [cur] = v.id ? await tx.select({ kind: teams.kind }).from(teams).where(and(eq(teams.id, v.id), eq(teams.workspaceId, user.workspaceId))) : [];
      const kind = cur?.kind ?? v.kind; // fixed after creation
      // Who is in a clients team decides what clients can open, so only owners and admins touch one.
      if (kind === "clients" && !canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only organisation owners and admins can change a clients team.");
      // The two never mix. People already in a members team stay (existing rows are left alone).
      const had = v.id ? new Set((await tx.select({ id: teamMembers.userId }).from(teamMembers).where(eq(teamMembers.teamId, v.id))).map((r) => r.id)) : new Set<string>();
      if (kind === "members" && found.some((f) => f.role === "guest" && !had.has(f.id))) throw new AppError("VALIDATION", GUEST_IN_MEMBERS_TEAM);
      if (kind === "clients" && found.some((f) => f.role !== "guest")) throw new AppError("VALIDATION", "A clients team can only hold guests.");
      const taken = await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.workspaceId, user.workspaceId), sql`lower(${teams.name}) = lower(${v.name})`, v.id ? ne(teams.id, v.id) : undefined));
      if (taken.length) throw new AppError("CONFLICT", "A team with this name already exists.");
      const values = { name: v.name, description: v.description, leadUserId: v.leadUserId, color: v.color, emoji: v.emoji };
      let teamId = v.id;
      if (teamId) {
        const [t] = await tx.update(teams).set(values).where(and(eq(teams.id, teamId), eq(teams.workspaceId, user.workspaceId))).returning({ id: teams.id });
        if (!t) throw new AppError("NOT_FOUND", "This team doesn't exist any more.");
        // A team that holds an Edit or Full page share carries that access to its members: only an owner or admin changes who is in it (else manage_teams could add oneself).
        const cur = (await tx.select({ id: teamMembers.userId }).from(teamMembers).where(eq(teamMembers.teamId, teamId))).map((r) => r.id);
        if (!canManageOrg(user.role) && (cur.length !== ids.length || ids.some((i) => !cur.includes(i)))) {
          const [grant] = await tx.select({ id: pageShares.id }).from(pageShares).where(and(eq(pageShares.teamId, teamId), inArray(pageShares.level, ["edit", "full"]))).limit(1);
          if (grant) throw new AppError("FORBIDDEN", "This team has access to pages. Only organisation owners and admins can change who is in it.");
        }
        await tx.delete(teamMembers).where(eq(teamMembers.teamId, teamId));
      } else [{ id: teamId }] = await tx.insert(teams).values({ ...values, kind: v.kind, workspaceId: user.workspaceId }).returning({ id: teams.id });
      if (ids.length) await tx.insert(teamMembers).values(ids.map((userId) => ({ teamId: teamId!, userId })));
    });
    await audit(user, v.id ? "org.team.update" : "org.team.create", { name: v.name });
  });
}

/** Deletes a team (its memberships go with it; the people stay). */
export async function deleteTeam(teamId: string) {
  return run(async () => {
    const user = await requireCapability("manage_teams");
    const [t] = await db.delete(teams).where(and(eq(teams.id, z.uuid().parse(teamId)), eq(teams.workspaceId, user.workspaceId), canManageOrg(user.role) ? undefined : eq(teams.kind, "members"))).returning({ name: teams.name });
    if (!t) throw new AppError("NOT_FOUND", "This team doesn't exist any more.");
    await audit(user, "org.team.delete", { name: t.name });
  });
}

/* Teamspaces ------------------------------------------------------------------------------------------------------ */

const teamspacePatch = z.object({
  name: z.string().trim().min(1, "Give the teamspace a name.").max(60).optional(),
  visibility: z.enum(["open", "closed", "private"]).optional(),
  archived: z.boolean().optional(),
});

/**
 * Admin edits from Settings ▸ Organisation ▸ Teamspaces: rename, visibility, archive or restore any of the
 * organisation's teamspaces, member or not. (Creating one is createTeamspace in actions.ts.)
 */
export async function updateOrgTeamspace(teamspaceId: string, patch: z.input<typeof teamspacePatch>) {
  return run(async () => {
    const user = await requireAdmin();
    const id = z.uuid().parse(teamspaceId);
    const v = teamspacePatch.parse(patch);
    const [ts] = await db.select({ id: teamspaces.id, archivedAt: teamspaces.archivedAt, isDefault: teamspaces.isDefault }).from(teamspaces).where(and(eq(teamspaces.id, id), eq(teamspaces.workspaceId, user.workspaceId)));
    if (!ts) throw new AppError("NOT_FOUND", "This teamspace doesn't exist in this organisation.");
    if (ts.isDefault && v.visibility && v.visibility !== "open") throw new AppError("VALIDATION", "A default teamspace must be Open. Turn Default off first.");
    const name = v.name;
    if (name || v.archived === false) {
      const [cur] = name ? [{ name }] : await db.select({ name: teamspaces.name }).from(teamspaces).where(eq(teamspaces.id, id));
      const taken = await db.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), ne(teamspaces.id, id), sql`lower(${teamspaces.name}) = lower(${cur.name})`));
      if (taken.length) throw new AppError("CONFLICT", "A teamspace with this name already exists.");
    }
    await db
      .update(teamspaces)
      .set({ name, visibility: v.visibility, ...(v.archived === undefined ? {} : { archivedAt: v.archived ? (ts.archivedAt ?? new Date()) : null }), updatedAt: new Date() })
      .where(eq(teamspaces.id, id));
    await audit(user, "org.teamspace", { teamspaceId: id, ...v });
  });
}

/** Default teamspace on or off (setDefaultIn in org.ts): on makes it Open and adds every active non-guest person; off removes nobody. */
export async function setTeamspaceDefault(teamspaceId: string, on: boolean) {
  return run(async () => {
    const user = await requireAdmin();
    const v = z.object({ id: z.uuid(), on: z.boolean() }).parse({ id: teamspaceId, on });
    await db.transaction((tx) => setDefaultIn(user, v.id, v.on, tx)).catch(refusal);
  });
}
