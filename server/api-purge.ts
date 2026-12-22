/*
 * 7.7 SN-10/11: housekeeping for the API, started from server/collab.ts (phase 11a registers it; needs a collab restart). Once an hour:
 * drops api_call_log rows older than 90 days and idempotency answers older than 24 hours, and pauses tokens whose owner is no longer an
 * active non-guest member (the live check in the gate already refuses them; this makes the Settings list say so and writes the admin line).
 */
import type postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

export async function purgeApi(sql: Sql): Promise<{ calls: number; idempotency: number; paused: number }> {
  const calls = await sql`delete from api_call_log where created_at < now() - interval '90 days'`;
  const idem = await sql`delete from api_idempotency where created_at < now() - interval '24 hours'`;
  const paused = await sql`
    with p as (
      update api_tokens t set status = 'paused', pause_reason = 'The owner is no longer an active member.', updated_at = now()
      from users u
      where u.id = t.owner_id and t.status = 'active' and (not u.active or u.removed_at is not null or u.role = 'guest')
      returning t.id, t.workspace_id, t.name
    )
    insert into audit_log (workspace_id, actor_id, actor_label, action, target_type, target_id, target_label, detail)
    select workspace_id, null, 'PBS', 'api_token.paused', 'api_token', id, name, '{"reason":"The owner is no longer an active member."}'::jsonb from p
    returning id`;
  return { calls: calls.count, idempotency: idem.count, paused: paused.count };
}

export function startApiPurge(sql: Sql, every = 60 * 60_000) {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    purgeApi(sql)
      .catch((e) => console.error("[api-purge]", (e as Error).message))
      .finally(() => void (busy = false));
  };
  setTimeout(tick, 30_000).unref();
  return setInterval(tick, every).unref();
}
