/*
 * TB-2 logic 9: someone added to a person column who can't open the row. Asked only on behalf of a person who may share
 * that row (the answer says who has no access), and only about members of their workspace: clients can't be chosen.
 * Sharing itself is the ordinary share action (share-actions.invite), after the person says yes.
 */
import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { pageAccess } from "./pages";
import { TABLE_CHANNEL } from "./table-engine";
import type { CurrentUser } from "./session";

const { notifications, pages, rowPersonState, users } = schema;

export async function cantOpenRow(user: CurrentUser, rowId: string, userIds: string[]): Promise<{ id: string; name: string }[]> {
  const a = await pageAccess(user, rowId);
  if (user.role === "guest" || !a?.level || !a.canShare || !a.page.parentId || a.page.deletedAt || !userIds.length) return [];
  const [table] = await db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, a.page.parentId));
  if (table?.kind !== "database") return [];
  const people = await db
    .select()
    .from(users)
    .where(and(inArray(users.id, userIds), eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt)));
  const out: { id: string; name: string }[] = [];
  for (const p of people) if (p.id !== user.id && p.role !== "guest" && !(await pageAccess(p, rowId))?.level) out.push({ id: p.id, name: p.name });
  return out;
}

/**
 * After "Share this row": 7.7's assignment loop (server/notify-events.ts) saw the person while they couldn't open the row and sent
 * nothing. Forgetting them there makes its next pass send the usual "assigned you" alert, with its folding and settings.
 */
export async function alertAfterShare(user: CurrentUser, rowId: string, userIds: string[]): Promise<void> {
  const a = await pageAccess(user, rowId);
  if (user.role === "guest" || !a?.level || !a.canShare || !a.page.parentId || !userIds.length) return;
  const people = await db.select().from(users).where(and(inArray(users.id, userIds), eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt)));
  let forgot = false;
  for (const p of people) {
    if (p.id === user.id || p.role === "guest" || !(await pageAccess(p, rowId))?.level) continue;
    // Already told about this row (also inside a folded item): never twice.
    const [told] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.userId, p.id), eq(notifications.kind, "assignment"), sql`(${notifications.pageId} = ${rowId} or ${notifications.params} -> 'target_ids' ? ${rowId})`))
      .limit(1);
    if (told) continue;
    await db.update(rowPersonState).set({ userIds: sql`array_remove(${rowPersonState.userIds}, ${p.id}::uuid)` }).where(eq(rowPersonState.pageId, rowId));
    forgot = true;
  }
  if (forgot) await db.execute(sql`select pg_notify(${TABLE_CHANNEL}, ${a.page.parentId})`);
}
