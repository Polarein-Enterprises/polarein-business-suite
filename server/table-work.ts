/*
 * PBS-7.2: picks up work on big tables that a crash or restart cut short (src/server/table-work.ts).
 */
import { sql } from "drizzle-orm";
import { db } from "../src/server/db";
import { withWorkspace } from "../src/server/db/tenant";
import { finishTableWork } from "../src/server/table-work";

export async function resumeTableWork() {
  const spaces = await db.execute<{ id: string }>(sql`select id from workspaces where deleted_at is null`);
  for (const { id } of spaces) {
    await withWorkspace(id, async () => {
      const tables = await db.execute<{ id: string }>(sql`select id from pages where workspace_id = ${id} and kind = 'database' and page_options ? 'pending'`);
      for (const t of tables) await finishTableWork({ id: t.id, workspaceId: id }).catch((e) => console.error("[table-work]", t.id, e));
    });
  }
}

export function startTableWork(every = 30_000) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    await resumeTableWork().catch((e) => console.error("[table-work]", e));
    busy = false;
  };
  void tick();
  return setInterval(tick, every).unref();
}
