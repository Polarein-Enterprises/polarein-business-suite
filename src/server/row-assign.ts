/*
 * TB-2 logic 9: someone added to a person column who can't open the row. Asked only on behalf of a person who may share
 * that row (the answer says who has no access), and only about members of their workspace: clients can't be chosen.
 * Sharing itself is the ordinary share action (share-actions.invite), after the person says yes.
 */
import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "./db";
import { pageAccess } from "./pages";
import type { CurrentUser } from "./session";

const { pages, users } = schema;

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
