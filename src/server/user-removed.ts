/*
 * 7.6 AC-15: what happens outside the database transaction when someone is removed or deactivated (src/server/org-actions.ts
 * changeMember), leaves by themselves (org-lifecycle-actions.ts) or has an invitation cancelled. The access itself already ended in that transaction (users.active, removed_at, memberships), so their next
 * request fails. Here: their Google connection is revoked (7.5 revokeGoogleConnection: tokens revoked at Google, calendar watches
 * stopped, cache deleted) and the collab process is told to close their open sockets at once (pg_notify; it also re-checks every
 * 60 s on its own, server/access-recheck.ts). 7.7: their Claude connector grants are revoked and their API tokens paused at once (the API gate would also do it at the next request). No step may fail the removal: errors are logged and the 60 s recheck still runs.
 */
import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { pauseToken } from "./api/auth";
import { db, schema } from "./db";
import { revokeGoogleConnection } from "./google/connection";
import { revokeGrantsWhere } from "./mcp/grants";
import { dropRemovedVoices } from "./meetings/voice-removed";
import { tellTokenPaused } from "./notify/events";

export async function handleUserRemoved(workspaceId: string, userId: string, f: typeof fetch = fetch): Promise<void> {
  // 7.3 MT-21: only for someone removed (not deactivated): their voice profile and its sample.
  await dropRemovedVoices(userId).catch((e) => console.error("[user-removed] voice", e instanceof Error ? e.message : e));
  await revokeGoogleConnection(workspaceId, userId, f).catch((e) => console.error("[user-removed] google", e instanceof Error ? e.message : e));
  await revokeGrantsWhere(workspaceId, "user_removed", userId).catch((e) => console.error("[user-removed] mcp", e instanceof Error ? e.message : e));
  await (async () => {
    const tokens = await db.select({ id: schema.apiTokens.id, name: schema.apiTokens.name }).from(schema.apiTokens).where(and(eq(schema.apiTokens.workspaceId, workspaceId), eq(schema.apiTokens.ownerId, userId), eq(schema.apiTokens.status, "active")));
    if (!tokens.length) return;
    const [person] = await db.select({ name: schema.users.name }).from(schema.users).where(and(eq(schema.users.id, userId), eq(schema.users.workspaceId, workspaceId)));
    for (const t of tokens) {
      await pauseToken(t.id, workspaceId, t.name, "The owner is no longer an active member.");
      await tellTokenPaused(workspaceId, { id: userId, name: person?.name ?? "" }, t);
    }
  })().catch((e) => console.error("[user-removed] api tokens", e instanceof Error ? e.message : e));
  // Push devices of someone removed stop for good; a deactivated person's stay for when they are reactivated.
  await db
    .update(schema.pushSubscriptions)
    .set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(schema.pushSubscriptions.userId, userId), isNull(schema.pushSubscriptions.revokedAt), sql`exists (select 1 from users u where u.id = ${userId} and u.removed_at is not null)`))
    .catch((e) => console.error("[user-removed] push", e instanceof Error ? e.message : e));
  await db.execute(sql`select pg_notify('pbs_access_changed', ${userId})`).catch((e) => console.error("[user-removed] notify", e instanceof Error ? e.message : e));
}
