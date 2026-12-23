/*
 * 7.9: for a write whose own notice tells the person it names (a meeting task, a workflow approval): written inside that
 * transaction, so the 7.7 assignment loop (server/notify-events.ts) doesn't announce the same task a second time. They follow
 * the row as if the loop had told them. No "server-only": the collab process.
 */
import { sql } from "drizzle-orm";
import { schema, type db } from "./db";

type Tx = Pick<typeof db, "insert" | "execute">;

export async function alreadyTold(tx: Tx, o: { rowId: string; propId: string; userId: string }): Promise<void> {
  await tx.insert(schema.rowPersonState).values({ pageId: o.rowId, propId: o.propId, userIds: [o.userId] }).onConflictDoNothing();
  await tx.execute(sql`
    insert into follows (workspace_id, user_id, page_id, mode, reason)
    select u.workspace_id, u.id, p.id, 'following', 'assigned' from users u join pages p on p.id = ${o.rowId} and p.workspace_id = u.workspace_id
    where u.id = ${o.userId} and u.role <> 'guest' and u.active and u.removed_at is null
    on conflict (user_id, page_id) do nothing`);
}
