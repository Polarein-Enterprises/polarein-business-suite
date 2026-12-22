"use server";

/*
 * 7.6 AC-20: custom roles. A role is a name and a set of the six capabilities (src/lib/org.ts); it can be given to Members only and
 * only ever ADDS to what a Member can do (src/server/capabilities.ts). Owners and admins manage roles; every change is audited.
 * Deleting a role puts its people back to plain Member (users.custom_role_id is ON DELETE SET NULL).
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { ORG_CAPABILITIES } from "@/lib/org";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { run, requireAdmin } from "./org-run";
import { AppError } from "./pages";

const { orgRoles, users } = schema;
const MAX_ROLES = 50;

const roleSchema = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Give the role a name.").max(80, "Keep the role name to 80 characters."),
  capabilities: z.array(z.enum(ORG_CAPABILITIES)).max(ORG_CAPABILITIES.length).transform((c) => [...new Set(c)]),
});

/** The roles, with who holds each, and the Members a role could go to. */
export async function listRoles() {
  const user = await requireAdmin();
  const [roles, people] = await Promise.all([
    db.select({ id: orgRoles.id, name: orgRoles.name, capabilities: orgRoles.capabilities }).from(orgRoles).where(eq(orgRoles.workspaceId, user.workspaceId)).orderBy(asc(sql`lower(${orgRoles.name})`)),
    db
      .select({ id: users.id, name: users.name, email: users.email, customRoleId: users.customRoleId })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.role, "member"), eq(users.active, true), isNull(users.removedAt)))
      .orderBy(asc(sql`lower(${users.name})`)),
  ]);
  return { roles, members: people };
}
export type RolesData = Awaited<ReturnType<typeof listRoles>>;

/** Creates a role, or renames it and replaces its capabilities. */
export async function saveRole(input: z.input<typeof roleSchema>) {
  return run(async () => {
    const user = await requireAdmin();
    const v = roleSchema.parse(input);
    await db.transaction(async (tx) => {
      const same = await tx.select({ id: orgRoles.id }).from(orgRoles).where(and(eq(orgRoles.workspaceId, user.workspaceId), sql`lower(${orgRoles.name}) = lower(${v.name})`));
      if (same.some((r) => r.id !== v.id)) throw new AppError("CONFLICT", "A role with this name already exists.");
      if (v.id) {
        const [before] = await tx.select({ capabilities: orgRoles.capabilities }).from(orgRoles).where(and(eq(orgRoles.id, v.id), eq(orgRoles.workspaceId, user.workspaceId)));
        if (!before) throw new AppError("NOT_FOUND", "This role doesn't exist any more.");
        await tx.update(orgRoles).set({ name: v.name, capabilities: v.capabilities, updatedAt: new Date() }).where(and(eq(orgRoles.id, v.id), eq(orgRoles.workspaceId, user.workspaceId)));
        await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "role.updated", targetType: "role", targetId: v.id, targetLabel: v.name, detail: { from: before.capabilities, to: v.capabilities } });
      } else {
        const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(orgRoles).where(eq(orgRoles.workspaceId, user.workspaceId));
        if (n.n >= MAX_ROLES) throw new AppError("VALIDATION", `An organisation can have up to ${MAX_ROLES} roles.`);
        const [row] = await tx.insert(orgRoles).values({ workspaceId: user.workspaceId, name: v.name, capabilities: v.capabilities }).returning({ id: orgRoles.id });
        await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "role.created", targetType: "role", targetId: row.id, targetLabel: v.name, detail: { capabilities: v.capabilities } });
      }
    });
  });
}

/** Deletes a role; the people who had it are plain Members again. */
export async function deleteRole(roleId: string) {
  return run(async () => {
    const user = await requireAdmin();
    const id = z.uuid().parse(roleId);
    await db.transaction(async (tx) => {
      const [held] = await tx.select({ n: sql<number>`count(*)::int` }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.customRoleId, id)));
      const [r] = await tx.delete(orgRoles).where(and(eq(orgRoles.id, id), eq(orgRoles.workspaceId, user.workspaceId))).returning({ name: orgRoles.name });
      if (!r) throw new AppError("NOT_FOUND", "This role doesn't exist any more.");
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "role.deleted", targetType: "role", targetId: id, targetLabel: r.name, detail: { people: held.n } });
    });
  });
}

/** Gives a Member a role, or takes it away (roleId null). Only an active Member of this organisation can hold one. */
export async function assignRole(userId: string, roleId: string | null) {
  return run(async () => {
    const user = await requireAdmin();
    const uid = z.uuid().parse(userId);
    const rid = z.uuid().nullable().parse(roleId);
    await db.transaction(async (tx) => {
      const [t] = await tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.id, uid), eq(users.workspaceId, user.workspaceId), eq(users.role, "member"), eq(users.active, true), isNull(users.removedAt)))
        .for("update");
      if (!t) throw new AppError("VALIDATION", "A custom role can only go to an active Member of this organisation.");
      let roleName: string | null = null;
      if (rid) {
        const [r] = await tx.select({ name: orgRoles.name }).from(orgRoles).where(and(eq(orgRoles.id, rid), eq(orgRoles.workspaceId, user.workspaceId)));
        if (!r) throw new AppError("NOT_FOUND", "This role doesn't exist any more.");
        roleName = r.name;
      }
      await tx.update(users).set({ customRoleId: rid }).where(and(eq(users.id, uid), eq(users.workspaceId, user.workspaceId)));
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: rid ? "role.assigned" : "role.unassigned", targetType: "user", targetId: uid, targetLabel: t.name, detail: { role: roleName } });
    });
  });
}
