/*
 * R33-6: people who left by themselves before leaving counted as removal (org-lifecycle.ts leaveOrg) still have their voice
 * profile, Google connection, tokens and devices. Found from the org.leave audit lines and cleaned up at server start
 * (src/instrumentation.ts). Once per person: removed_at is set first, so they are never picked again. Someone who came back
 * (an invitation or an admin's change after the leave) is never touched, whatever happened to them later.
 */
import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { asSystem, withWorkspace } from "./db/tenant";
import { handleUserRemoved } from "./user-removed";

const { users } = schema;

export async function cleanUpLeavers(f: typeof fetch = fetch): Promise<number> {
  const found = await asSystem(() =>
    db.execute<{ id: string; workspace_id: string; left_at: string }>(sql`
      select u.id, u.workspace_id, max(l.created_at)::text as left_at
      from users u join audit_log l on l.workspace_id = u.workspace_id and l.actor_id = u.id and l.action = 'org.leave'
      where not u.active and u.removed_at is null
        and not exists (
          select 1 from audit_log x where x.workspace_id = u.workspace_id and x.created_at > l.created_at
            and ((x.action = 'org.invite' and lower(x.detail ->> 'email') = lower(u.email))
              or (x.action = 'org.member' and x.detail ->> 'userId' = u.id::text)))
      group by u.id, u.workspace_id`),
  );
  let done = 0;
  for (const p of [...found])
    await withWorkspace(p.workspace_id, async () => {
      const [mine] = await db.update(users).set({ removedAt: new Date(p.left_at) }).where(and(eq(users.id, p.id), eq(users.active, false), isNull(users.removedAt))).returning({ id: users.id });
      if (!mine) return;
      await handleUserRemoved(p.workspace_id, p.id, f);
      done++;
    }).catch((e) => console.error("[left-cleanup]", (e as Error).name));
  return done;
}
