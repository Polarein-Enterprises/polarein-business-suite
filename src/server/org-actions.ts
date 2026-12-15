"use server";
/*
 * Settings ▸ Organisation (docs/organisation.md). Every change: who is asking (owners and admins only, checked here),
 * validate with zod, change the current workspace only, refresh the app shell. Errors come back as { ok: false, error }.
 */
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { allSettingsSchema } from "@/lib/appearance";
import { billingSchema, CURRENCIES, ORG_ROLES, orgDetailsSchema, orgMemberError, TEAM_COLORS, type OrgRole } from "@/lib/org";
import { MAX_INVITES, type InviteResult } from "@/lib/org-invite";
import { readSecurity } from "@/lib/org-security";
import { isIconEmojiValue } from "@/lib/teamspace-icon";
import { requestEmailLink } from "./auth-actions";
import { db, schema } from "./db";
import { checkIconFile } from "./files";
import { inviteInto, inviteOptions, joinDefaultTeamspaces, OrgRefusal, setDefaultIn } from "./org";
import { audit, requireAdmin, run } from "./org-run";
import { AppError } from "./pages";
import { getCurrentUser } from "./session";

const { users, workspaces, teams, teamMembers, teamspaces, auditLog } = schema;
export type { OrgResult } from "./org-run";

const generalSchema = z.object({
  name: z.string().trim().min(1, "Give the organisation a name.").max(80, "Keep the name to 80 characters."),
  /** Blank: the built-in time zone. */
  timezone: z.union([z.literal(""), allSettingsSchema.shape["workspace.timezone"].unwrap()]),
  currency: z.union([z.literal(""), z.enum(CURRENCIES.map((c) => c[0]) as [string, ...string[]])]),
  details: orgDetailsSchema,
});

/** General: the name (workspaces.name, so the switcher, sidebar and titles follow), time zone, currency and the "org" details. */
export async function saveOrgGeneral(input: z.input<typeof generalSchema>) {
  return run(async () => {
    const user = await requireAdmin();
    const v = generalSchema.parse(input);
    await checkIconFile(user.workspaceId, v.details.logoUrl);
    const keep: Record<string, unknown> = { org: v.details };
    if (v.timezone) keep["workspace.timezone"] = v.timezone;
    if (v.currency) keep["tables.currency"] = v.currency;
    const ws = workspaces;
    await db.transaction(async (tx) => {
      // One statement: drop the keys this form owns, add the new ones; the email setup and other defaults stay.
      await tx
        .update(ws)
        .set({ name: v.name, settings: sql`(${ws.settings} - array['org','workspace.timezone','tables.currency']::text[]) || ${JSON.stringify(keep)}::jsonb` })
        .where(eq(ws.id, user.workspaceId));
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "org.general", detail: { name: v.name } });
    });
  });
}

/** Billing details: invoice name, email, address and tax ID. */
export async function saveOrgBilling(input: z.input<typeof billingSchema>) {
  return run(async () => {
    const user = await requireAdmin();
    const v = billingSchema.parse(input);
    await db
      .update(workspaces)
      .set({ settings: sql`${workspaces.settings} || jsonb_build_object('org.billing', ${JSON.stringify(v)}::jsonb)` })
      .where(eq(workspaces.id, user.workspaceId));
    await audit(user, "org.billing", {});
  });
}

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
      const link = await requestEmailLink(line.email);
      if (!link.ok) line.note = `The sign-in link wasn't sent: ${link.error}`;
    }
  });
  return r.ok ? { ok: true, results } : r;
}

type Change = OrgRole | "deactivate" | "remove" | "activate";

/** One member change under a lock on the organisation's people, so two changes at once can't leave it without an owner. */
async function changeMember(userId: string, change: Change) {
  const user = await requireAdmin();
  const id = z.uuid().parse(userId);
  await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: users.id, role: users.role, active: users.active })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), isNull(users.removedAt)))
      .for("update");
    const target = rows.find((r) => r.id === id);
    if (!target) throw new AppError("NOT_FOUND", "That person isn't in this organisation.");
    const owners = rows.filter((r) => r.role === "owner" && r.active).length;
    const err = orgMemberError({ actor: user.role, target: target.role, self: id === user.id, change, owners: target.active ? owners : owners + 1 });
    if (err) throw new AppError("FORBIDDEN", err);
    if (change === "guest" && target.role !== "guest") {
      const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
      if (!readSecurity(ws?.settings).allowGuests) throw new AppError("FORBIDDEN", "Guests are turned off for this organisation. An owner can turn them on in Security.");
    }
    if (change === "activate" || change === "deactivate") await tx.update(users).set({ active: change === "activate" }).where(eq(users.id, id));
    else if (change === "remove") {
      // Their pages stay where they are; nothing is reassigned. A teamspace they solely own keeps them as owner.
      await tx.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, id));
      await tx.delete(teamMembers).where(eq(teamMembers.userId, id));
      await tx.execute(sql`delete from teamspace_members m where m.user_id = ${id} and not (m.role = 'owner' and (select count(*) from teamspace_members o where o.teamspace_id = m.teamspace_id and o.role = 'owner') = 1)`);
    } else await tx.update(users).set({ role: change }).where(eq(users.id, id));
    // Reactivated, or a guest made a member: into every default teamspace (joinDefaultTeamspaces skips guests).
    if (change === "activate" || (target.role === "guest" && change !== "guest")) await joinDefaultTeamspaces(user.workspaceId, [id], tx);
    await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "org.member", detail: { userId: id, change } });
  });
}

export async function setMemberRole(userId: string, next: OrgRole) {
  return run(() => changeMember(userId, role.parse(next)));
}
export async function setMemberActive(userId: string, active: boolean) {
  return run(() => changeMember(userId, active ? "activate" : "deactivate"));
}
/** Removes someone from the organisation: hidden from Members and People, out of its teams and teamspaces. */
export async function removeMember(userId: string) {
  return run(() => changeMember(userId, "remove"));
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
});

/** Creates or edits a team and replaces its members. The lead and members must be people in this organisation. */
export async function saveTeam(input: z.input<typeof teamSchema>) {
  return run(async () => {
    const user = await requireAdmin();
    const v = teamSchema.parse(input);
    const ids = [...new Set([...v.memberIds, ...(v.leadUserId ? [v.leadUserId] : [])])];
    if (ids.length) {
      const found = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, user.workspaceId), isNull(users.removedAt), inArray(users.id, ids)));
      if (found.length !== ids.length) throw new AppError("VALIDATION", "Pick people from this organisation.");
    }
    await db.transaction(async (tx) => {
      const taken = await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.workspaceId, user.workspaceId), sql`lower(${teams.name}) = lower(${v.name})`, v.id ? ne(teams.id, v.id) : undefined));
      if (taken.length) throw new AppError("CONFLICT", "A team with this name already exists.");
      const values = { name: v.name, description: v.description, leadUserId: v.leadUserId, color: v.color, emoji: v.emoji };
      let teamId = v.id;
      if (teamId) {
        const [t] = await tx.update(teams).set(values).where(and(eq(teams.id, teamId), eq(teams.workspaceId, user.workspaceId))).returning({ id: teams.id });
        if (!t) throw new AppError("NOT_FOUND", "This team doesn't exist any more.");
        await tx.delete(teamMembers).where(eq(teamMembers.teamId, teamId));
      } else [{ id: teamId }] = await tx.insert(teams).values({ ...values, workspaceId: user.workspaceId }).returning({ id: teams.id });
      if (ids.length) await tx.insert(teamMembers).values(ids.map((userId) => ({ teamId: teamId!, userId })));
    });
    await audit(user, v.id ? "org.team.update" : "org.team.create", { name: v.name });
  });
}

/** Deletes a team (its memberships go with it; the people stay). */
export async function deleteTeam(teamId: string) {
  return run(async () => {
    const user = await requireAdmin();
    const [t] = await db.delete(teams).where(and(eq(teams.id, z.uuid().parse(teamId)), eq(teams.workspaceId, user.workspaceId))).returning({ name: teams.name });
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
