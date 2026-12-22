/*
 * 7.6 AC-15 / AC-12: the nightly sweep, started from server/collab.ts. Once a day after 03:45 UTC (kept in memory: a restart at worst
 * repeats one harmless pass) it deletes page shares that expired over 30 days ago (an expired share already gives nothing), link
 * redemptions of links revoked or expired over 30 days ago, and public-form rate-limit rows older than 2 days. Needs a collab restart.
 */
import type postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

export async function sweepAccess(sql: Sql): Promise<{ shares: number; redemptions: number; limits: number }> {
  const shares = await sql`delete from page_shares where expires_at is not null and expires_at < now() - interval '30 days'`;
  const redemptions = await sql`delete from share_link_redemptions r using share_links l where l.id = r.link_id and coalesce(l.revoked_at, l.expires_at) < now() - interval '30 days'`;
  const limits = await sql`delete from form_rate_limits where window_start < now() - interval '2 days'`;
  return { shares: shares.count, redemptions: redemptions.count, limits: limits.count };
}

export function startAccessSweep(sql: Sql, every = 60_000) {
  let ran = "";
  let busy = false;
  return setInterval(() => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (busy || ran === day || now.getUTCHours() * 60 + now.getUTCMinutes() < 225) return;
    busy = true;
    sweepAccess(sql)
      .then(() => void (ran = day))
      .catch((e) => console.error("[access-sweep]", (e as Error).message))
      .finally(() => void (busy = false));
  }, every).unref();
}
