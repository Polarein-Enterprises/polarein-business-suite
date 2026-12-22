"use server";
/*
 * Teamspace member roles and project titles, and the person card. Same shape as actions.ts.
 * Role changes: teamspace owners and organisation owners/admins. Project titles: editors (viewers only their own).
 */
import { clientPeople } from "./client-shell";
import { isClient } from "@/lib/access";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { memberChangeError, PROJECT_TITLE_MAX, TEAMSPACE_ROLES } from "@/lib/teamspace-roles";
import { db, schema } from "./db";
import { AppError, getPersonProfile, requireTeamspace, requireTeamspaceManager } from "./pages";
import { canManageOrg } from "@/lib/org";
import { getCurrentUser } from "./session";

const { teamspaceMembers } = schema;

const input = z.object({
  teamspaceId: z.uuid(),
  userId: z.uuid(),
  patch: z.object({
    role: z.enum(TEAMSPACE_ROLES).optional(),
    /** Blank clears it. */
    title: z.string().trim().max(PROJECT_TITLE_MAX, `Keep the role in this project to ${PROJECT_TITLE_MAX} characters.`).transform((s) => s || null).nullable().optional(),
  }),
});

/** Changes someone's role (owners only; the last owner stays) and/or their role in this project. */
export async function setTeamspaceMember(teamspaceId: string, userId: string, patch: { role?: (typeof TEAMSPACE_ROLES)[number]; title?: string | null }) {
  try {
    const user = await getCurrentUser();
    const v = input.parse({ teamspaceId, userId, patch });
    await requireTeamspace(user, v.teamspaceId, "view");
    // Roles are the teamspace's people settings: its owners and organisation owners/admins (passed on as "owner").
    if (v.patch.role !== undefined) await requireTeamspaceManager(user, v.teamspaceId, true);
    // Someone else's project title is content: it takes Can edit in the teamspace (organisation owners/admins aside).
    if (v.patch.title !== undefined && v.userId !== user.id && !canManageOrg(user.role)) await requireTeamspace(user, v.teamspaceId, "edit");
    await db.transaction(async (tx) => {
      // Lock the teamspace's rows so two demotions at once can't leave it without an owner.
      const rows = await tx.select({ userId: teamspaceMembers.userId, role: teamspaceMembers.role }).from(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, v.teamspaceId)).for("update");
      const roleOf = (id: string) => rows.find((r) => r.userId === id)?.role ?? null;
      const err = memberChangeError({
        actor: canManageOrg(user.role) ? "owner" : roleOf(user.id),
        target: roleOf(v.userId),
        self: v.userId === user.id,
        role: v.patch.role,
        title: v.patch.title !== undefined,
        ownerCount: rows.filter((r) => r.role === "owner").length,
      });
      if (err) throw new AppError("FORBIDDEN", err);
      // A guest (client) can't own a teamspace: owner would give them Full access and its people settings.
      if (v.patch.role === "owner") {
        const [target] = await tx.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, v.userId));
        if (target?.role === "guest") throw new AppError("FORBIDDEN", "Guests can't be teamspace owners.");
      }
      if (v.patch.role === undefined && v.patch.title === undefined) return;
      await tx.update(teamspaceMembers).set(v.patch).where(and(eq(teamspaceMembers.teamspaceId, v.teamspaceId), eq(teamspaceMembers.userId, v.userId)));
    });
    revalidatePath(`/t/${v.teamspaceId}`);
    return { ok: true as const };
  } catch (e) {
    if (e instanceof AppError) return { ok: false as const, error: e.message };
    if (e instanceof z.ZodError) return { ok: false as const, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

/** The person card for PersonPanel; null if they're not in this workspace. */
export async function getPerson(userId: string) {
  const user = await getCurrentUser();
  const id = z.uuid().parse(userId);
  if (isClient(user) && !(await clientPeople(user)).some((p) => p.id === id)) return null; // 7.6 AC-14
  return getPersonProfile(user, id);
}
