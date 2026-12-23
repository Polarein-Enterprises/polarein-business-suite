/*
 * 7.6 AC-8: what happens when the emergency sign-in link is used: a line in the Audit log of each organisation the person
 * administers, and an Inbox alert to its other owners and admins (email may be the thing that is broken).
 */
import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { translator } from "../i18n/translator";
import { writeAudit } from "./audit-write";
import { db, schema } from "./db";
import { asSystem, withWorkspace } from "./db/tenant";

const { users, notifications } = schema;
const say = translator(undefined, "workspace.emergency");

export async function emergencyUsed(email: string): Promise<void> {
  const admin = and(inArray(users.role, ["owner", "admin"]), eq(users.active, true), isNull(users.removedAt));
  const mine = await asSystem(() => db.select({ id: users.id, workspaceId: users.workspaceId, name: users.name }).from(users).where(and(eq(users.email, email), admin)));
  for (const me of mine)
    await withWorkspace(me.workspaceId, () =>
      db.transaction(async (tx) => {
        await writeAudit(tx, { workspaceId: me.workspaceId, actorId: me.id, actorLabel: me.name, action: "emergency_login.used", targetType: "user", targetId: me.id, targetLabel: me.name });
        const others = (await tx.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, me.workspaceId), admin))).filter((u) => u.id !== me.id);
        const detail = { subject: say("subject"), message: say("message", { name: me.name }), label: say("label"), href: "/settings/organisation/security" };
        if (others.length) await tx.insert(notifications).values(others.map((u) => ({ workspaceId: me.workspaceId, userId: u.id, actorId: me.id, kind: "connector_attention" as const, sourceId: `emergency:${me.id}:${Date.now()}`, detail })));
      }),
    );
}
