/*
 * R33-6: people who left by themselves before leaving counted as removal (org-lifecycle.ts leaveOrg) still have their voice
 * profile, Google connection, tokens and devices. Found from the org.leave audit lines and cleaned up at server start
 * (src/instrumentation.ts). R36-F: picked by what is still left of them, so a clean-up cut off halfway is done again; once
 * nothing is left they aren't picked. Someone who came back (an invitation or an admin's change after the leave) is never
 * touched, whatever happened to them later.
 */
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { asSystem, withWorkspace } from "./db/tenant";
import { handleUserRemoved } from "./user-removed";

const { users } = schema;

export async function cleanUpLeavers(f: typeof fetch = fetch): Promise<number> {
  const found = await asSystem(() =>
    db.execute<{ id: string; workspace_id: string; left_at: string }>(sql`
      select u.id, u.workspace_id, max(l.created_at)::text as left_at
      from users u join audit_log l on l.workspace_id = u.workspace_id and l.actor_id = u.id and l.action = 'org.leave'
      where not u.active
        and (u.removed_at is null
          or exists (select 1 from voice_profiles v where v.user_id = u.id)
          or exists (select 1 from user_connections c where c.user_id = u.id and c.provider = 'google')
          or exists (select 1 from api_tokens t where t.owner_id = u.id and t.status = 'active')
          or exists (select 1 from mcp_grants g where g.user_id = u.id and g.status = 'active')
          or exists (select 1 from push_subscriptions d where d.user_id = u.id and d.revoked_at is null))
        and not exists (
          select 1 from audit_log x where x.workspace_id = u.workspace_id and x.created_at > l.created_at
            and ((x.action = 'org.invite' and lower(x.detail ->> 'email') = lower(u.email))
              or (x.action = 'org.member' and x.detail ->> 'userId' = u.id::text)))
      group by u.id, u.workspace_id`),
  );
  let done = 0;
  for (const p of [...found])
    await withWorkspace(p.workspace_id, async () => {
      const [mine] = await db.update(users).set({ removedAt: sql`coalesce(${users.removedAt}, ${new Date(p.left_at).toISOString()}::timestamptz)` }).where(and(eq(users.id, p.id), eq(users.active, false))).returning({ id: users.id });
      if (!mine) return;
      await handleUserRemoved(p.workspace_id, p.id, f);
      done++;
    }).catch((e) => console.error("[left-cleanup]", (e as Error).name));
  return done;
}
