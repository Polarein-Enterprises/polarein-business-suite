import "server-only";
/*
 * 7.1: who may be given access, checked on the server wherever access is granted (invite, approving a request): the
 * person must still be active in this workspace, and an organisation guest (client) only where the organisation lets
 * this person share with clients, at no more than its client maximum (Settings ▸ Security).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { atLeast, type Level } from "@/lib/access";
import { canShareWithClients } from "@/lib/org-security";
import { db, schema } from "./db";
import { orgSecurity } from "./org-security";
import { AppError } from "./pages";
import type { CurrentUser } from "./session";

export async function grantableUsers(actor: CurrentUser, userIds: string[], level: Level) {
  if (!userIds.length) return [];
  const rows = await db
    .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, role: schema.users.role, settings: schema.users.settings })
    .from(schema.users)
    .where(and(inArray(schema.users.id, userIds), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.active, true), isNull(schema.users.removedAt)));
  if (rows.length !== new Set(userIds).size) throw new AppError("VALIDATION", "Someone you picked isn't an active member of this workspace.");
  if (rows.some((r) => r.role === "guest")) {
    const sec = await orgSecurity(actor.workspaceId);
    if (!canShareWithClients(sec, actor.role)) throw new AppError("FORBIDDEN", "Your organisation doesn't let you share with guests (Settings ▸ Security).");
    if (!atLeast(sec.clientMaxLevel, level)) throw new AppError("VALIDATION", `Guests can have at most ${sec.clientMaxLevel === "view" ? "Viewer" : sec.clientMaxLevel === "comment" ? "Commenter" : "Editor"} access in this organisation.`);
  }
  return rows;
}
