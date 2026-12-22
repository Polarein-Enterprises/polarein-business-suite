import { sql } from "drizzle-orm";
import type { db as Db } from "../db";

/** audit_log is append-only (AC-17); test cleanup must set the purge flag in the same transaction. */
export async function purgeAuditLog(db: typeof Db, workspaceIds: string[]) {
  if (!workspaceIds.length) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
    for (const id of workspaceIds) await tx.execute(sql`delete from audit_log where workspace_id = ${id}`);
  });
}
