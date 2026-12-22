/*
 * 7.8 GP-2/3: the collab process says it is alive by writing service_heartbeats('worker') every minute; the health
 * report reads it. Started from server/collab.ts (needs a collab restart).
 */
import type postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

export async function beat(sql: Sql, name = "worker"): Promise<void> {
  await sql`insert into service_heartbeats (name, at) values (${name}, now()) on conflict (name) do update set at = excluded.at`;
}

/** Beats now and then every `every` ms. A database error is logged and the next beat tries again. */
export function startHeartbeat(sql: Sql, every = 60_000) {
  const tick = () => void beat(sql).catch((e) => console.error("[heartbeat]", (e as Error).message));
  tick();
  return setInterval(tick, every).unref();
}
