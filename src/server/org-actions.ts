"use server";
/*
 * Settings ▸ Organisation (docs/organisation.md). Every change: who is asking (owners and admins only, checked here),
 * validate with zod, change the current workspace only, refresh the app shell. Errors come back as { ok: false, error }.
 */
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { allSettingsSchema } from "@/lib/appearance";
import { normalizeEmail } from "@/lib/auth";
import { billingSchema, canManageOrg, CURRENCIES, ORG_ROLES, orgDetailsSchema, orgMemberError, TEAM_COLORS, type OrgRole } from "@/lib/org";
import { isIconEmojiValue } from "@/lib/teamspace-icon";
import { requestEmailLink } from "./auth-actions";
import { db, schema } from "./db";
import { checkIconFile } from "./files";
import { AppError } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";

const { users, workspaces, teams, teamMembers, teamspaces, auditLog } = schema;
export type OrgResult = { ok: true; message?: string } | { ok: false; error: string };

async function run(fn: () => Promise<string | void>): Promise<OrgResult> {
  try {
    const message = await fn();
    revalidatePath("/", "layout");
    return message ? { ok: true, message } : { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

async function requireAdmin(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only organisation owners and admins can change this.");
  return user;
}

const audit = (user: CurrentUser, action: string, detail: Record<string, unknown>) => db.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action, detail });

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
const inviteSchema = z.object({
  email: z
    .string()
    .transform(normalizeEmail)
    .pipe(z.email("Enter a valid email address.").max(254)),
  name: z.string().trim().max(80, "Keep the name to 80 characters.").default(""),
  role: role.default("member"),
});

/**
 * Invite by email: a users row in this organisation (a removed or deactivated one comes back), then the usual
 * sign-in link (emailed when Email is set up; in development, printed in the server log).
 */
export async function inviteMember(input: z.input<typeof inviteSchema>) {
  return run(async () => {
    const user = await requireAdmin();
    const v = inviteSchema.parse(input);
    if (v.role === "owner" && user.role !== "owner") throw new AppError("FORBIDDEN", "Only owners can make someone owner.");
    const name = v.name || v.email.split("@")[0];
    const [existing] = await db.select().from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.email, v.email)));
    if (existing?.active && !existing.removedAt) throw new AppError("CONFLICT", `${v.email} is already in this organisation.`);
    if (existing) await db.update(users).set({ active: true, removedAt: null, role: v.role }).where(eq(users.id, existing.id));
    else await db.insert(users).values({ workspaceId: user.workspaceId, email: v.email, name, role: v.role });
    await audit(user, "org.invite", { email: v.email, role: v.role });
    const link = await requestEmailLink(v.email);
    return link.ok ? `Invited ${v.email}. ${link.message ?? ""}`.trim() : `Invited ${v.email}, but the sign-in link wasn't sent: ${link.error}`;
  });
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
    if (change === "activate" || change === "deactivate") await tx.update(users).set({ active: change === "activate" }).where(eq(users.id, id));
    else if (change === "remove") {
      // Their pages stay where they are; nothing is reassigned. A teamspace they solely own keeps them as owner.
      await tx.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, id));
      await tx.delete(teamMembers).where(eq(teamMembers.userId, id));
      await tx.execute(sql`delete from teamspace_members m where m.user_id = ${id} and not (m.role = 'owner' and (select count(*) from teamspace_members o where o.teamspace_id = m.teamspace_id and o.role = 'owner') = 1)`);
    } else await tx.update(users).set({ role: change }).where(eq(users.id, id));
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
    const [ts] = await db.select({ id: teamspaces.id, archivedAt: teamspaces.archivedAt }).from(teamspaces).where(and(eq(teamspaces.id, id), eq(teamspaces.workspaceId, user.workspaceId)));
    if (!ts) throw new AppError("NOT_FOUND", "This teamspace doesn't exist in this organisation.");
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
