/*
 * 7.6 AC-15: what happens outside the database transaction when someone is removed or deactivated (src/server/org-actions.ts
 * changeMember). The access itself already ended in that transaction (users.active, removed_at, memberships), so their next
 * request fails. Here: their Google connection is revoked (7.5 revokeGoogleConnection: tokens revoked at Google, calendar watches
 * stopped, cache deleted) and the collab process is told to close their open sockets at once (pg_notify; it also re-checks every
 * 60 s on its own, server/access-recheck.ts). Neither step may fail the removal: errors are logged and the 60 s recheck still runs.
 */
import "server-only";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { revokeGoogleConnection } from "./google/connection";

export async function handleUserRemoved(workspaceId: string, userId: string, f: typeof fetch = fetch): Promise<void> {
  await revokeGoogleConnection(workspaceId, userId, f).catch((e) => console.error("[user-removed] google", e instanceof Error ? e.message : e));
  await db.execute(sql`select pg_notify('pbs_access_changed', ${userId})`).catch((e) => console.error("[user-removed] notify", e instanceof Error ? e.message : e));
}
