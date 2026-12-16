import { sql } from "drizzle-orm";
import { db, schema } from "../db";

/*
 * A per-person limit for the actions that call out (Claude, calendar providers, mail, invites), counted in Postgres
 * (form_rate_limits, the table behind server/rate-limit.ts) so it survives restarts and is shared by every Node process.
 * Written against the table here, not through rate-limit.ts, because that file imports "server-only" and the db tests load this one.
 * ponytail: fixed one-minute windows, so a burst across a window edge can reach 2x `max`; use a sliding count if that matters.
 */

/** Start of the fixed window containing `now`. Pure. */
export const windowStart = (now: number, windowMs: number) => new Date(Math.floor(now / windowMs) * windowMs);

/** True when `key` already made `max` calls in this window; otherwise counts this call. Blocked calls are counted too. */
export async function limited(key: string, max: number, windowMs = 60_000, now = Date.now()): Promise<boolean> {
  const t = schema.formRateLimits;
  const [r] = await db
    .insert(t)
    .values({ bucket: `meetings:${windowMs}:${key}`, windowStart: windowStart(now, windowMs), hits: 1 })
    .onConflictDoUpdate({ target: [t.bucket, t.windowStart], set: { hits: sql`${t.hits} + 1` } })
    .returning({ hits: t.hits });
  // Old windows are dropped now and then (the sign-in and form code sweeps the same table too).
  if (Math.random() < 0.02) void db.delete(t).where(sql`${t.windowStart} < now() - interval '1 hour'`).catch(() => {});
  return r.hits > max;
}
