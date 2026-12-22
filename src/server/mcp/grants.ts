/*
 * 7.7 SN-12: the connector grants (one person's permission for one app in one organisation). List and Disconnect for the
 * Settings screens (phase 10c). A person sees and disconnects their own; owners and admins see and disconnect everyone's in
 * their organisation. Every change writes an audit line in the same transaction. Hashes never leave this file.
 */
import "server-only";
import { and, desc, eq, ne } from "drizzle-orm";
import { isClient } from "@/lib/access";
import { canManageOrg } from "@/lib/org";
import { writeAudit } from "../audit";
import { db, schema } from "../db";
import { AppError } from "../pages";
type CurrentUser = typeof schema.users.$inferSelect; // the session type, without importing the session (platform-gate rule 3)

type Person = Pick<CurrentUser, "id" | "name" | "role" | "workspaceId">;
type Writer = Pick<typeof db, "update" | "insert">;
export type RevokeReason = "person" | "admin" | "user_removed" | "token_reuse" | "mcp_disabled" | "client";

export type GrantRow = {
  id: string;
  userId: string;
  userName: string;
  clientName: string;
  scopes: ("read" | "write")[];
  status: "pending" | "active" | "revoked";
  lastUsedAt: Date | null;
  createdAt: Date;
};

/** Revokes one grant (and clears every secret on it). Returns false when it was already revoked or isn't in the workspace. */
export async function revokeGrant(q: Writer, g: { id: string; workspaceId: string; userId: string; clientName?: string }, by: { id: string | null; name?: string | null }, reason: RevokeReason): Promise<boolean> {
  const rows = await q
    .update(schema.mcpGrants)
    .set({ status: "revoked", revokedAt: new Date(), revokedBy: by.id, revokeReason: reason, codeHash: null, accessHash: null, refreshHash: null, prevRefreshHash: null, updatedAt: new Date() })
    .where(and(eq(schema.mcpGrants.id, g.id), eq(schema.mcpGrants.workspaceId, g.workspaceId), ne(schema.mcpGrants.status, "revoked")))
    .returning({ id: schema.mcpGrants.id });
  if (!rows.length) return false;
  await writeAudit(q, { workspaceId: g.workspaceId, actorId: by.id, actorLabel: by.name ?? null, action: "mcp.grant.revoke", targetType: "mcp_grant", targetId: g.id, targetLabel: g.clientName ?? null, detail: { reason, userId: g.userId } });
  return true;
}

function assertCanUse(user: Person & Pick<CurrentUser, "clientCompanyId">) {
  if (isClient(user)) throw new AppError("FORBIDDEN", "Guests can't connect apps.");
}

/** `all` is for owners and admins; everyone else gets their own. Revoked grants are left out. */
export async function listGrants(user: Person & Pick<CurrentUser, "clientCompanyId">, scope: "mine" | "all" = "mine"): Promise<GrantRow[]> {
  assertCanUse(user);
  if (scope === "all" && !canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only owners and admins can see everyone's connections.");
  const g = schema.mcpGrants;
  const rows = await db
    .select({ id: g.id, userId: g.userId, userName: schema.users.name, clientName: schema.mcpOauthClients.clientName, scopes: g.scopes, status: g.status, lastUsedAt: g.lastUsedAt, createdAt: g.createdAt })
    .from(g)
    .innerJoin(schema.users, eq(schema.users.id, g.userId))
    .innerJoin(schema.mcpOauthClients, eq(schema.mcpOauthClients.clientId, g.clientId))
    .where(and(eq(g.workspaceId, user.workspaceId), ne(g.status, "revoked"), scope === "mine" ? eq(g.userId, user.id) : undefined))
    .orderBy(desc(g.createdAt));
  return rows;
}

/** Disconnect: own grant, or any in the organisation for an owner or admin. Not found and not allowed look the same. */
export async function disconnectGrant(user: Person & Pick<CurrentUser, "clientCompanyId">, grantId: string): Promise<void> {
  assertCanUse(user);
  await db.transaction(async (tx) => {
    const [g] = await tx
      .select({ id: schema.mcpGrants.id, userId: schema.mcpGrants.userId, workspaceId: schema.mcpGrants.workspaceId, clientName: schema.mcpOauthClients.clientName })
      .from(schema.mcpGrants)
      .innerJoin(schema.mcpOauthClients, eq(schema.mcpOauthClients.clientId, schema.mcpGrants.clientId))
      .where(and(eq(schema.mcpGrants.id, grantId), eq(schema.mcpGrants.workspaceId, user.workspaceId)))
      .limit(1);
    if (!g || (g.userId !== user.id && !canManageOrg(user.role))) throw new AppError("NOT_FOUND", "That connection isn't there.");
    await revokeGrant(tx, g, user, g.userId === user.id ? "person" : "admin");
  });
}

/** For the code that removes a person or switches the connector off: every live grant of the person, or of the organisation. */
export async function revokeGrantsWhere(workspaceId: string, reason: "user_removed" | "mcp_disabled", userId?: string, by?: { id: string | null; name?: string | null }): Promise<number> {
  return db.transaction(async (tx) => {
    const live = await tx
      .select({ id: schema.mcpGrants.id, userId: schema.mcpGrants.userId, workspaceId: schema.mcpGrants.workspaceId })
      .from(schema.mcpGrants)
      .where(and(eq(schema.mcpGrants.workspaceId, workspaceId), ne(schema.mcpGrants.status, "revoked"), userId ? eq(schema.mcpGrants.userId, userId) : undefined));
    let n = 0;
    for (const g of live) if (await revokeGrant(tx, g, by ?? { id: null }, reason)) n++;
    return n;
  });
}
