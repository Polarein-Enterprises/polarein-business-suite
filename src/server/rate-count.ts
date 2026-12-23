/* The fixed-window limiter behind rate-limit.ts, without "server-only" so code the collab process loads can use it. Server code only. */
import { lt, sql } from "drizzle-orm";
import { db, schema } from "./db";

const { formRateLimits } = schema;

/**
 * One more hit on a fixed-window rate-limit bucket; returns the new count. Counted in Postgres (form_rate_limits),
 * shared by public forms (src/app/api/forms) and sign-in (src/server/auth-actions.ts). The form route sweeps old windows.
 */
export async function hit(bucket: string, windowStart: Date) {
  const [r] = await db
    .insert(formRateLimits)
    .values({ bucket, windowStart, hits: 1 })
    .onConflictDoUpdate({ target: [formRateLimits.bucket, formRateLimits.windowStart], set: { hits: sql`${formRateLimits.hits} + 1` } })
    .returning({ hits: formRateLimits.hits });
  return r.hits;
}

/** Drops windows older than 5 minutes (callers that don't sweep themselves). */
export const sweep = () => db.delete(formRateLimits).where(lt(formRateLimits.windowStart, new Date(Date.now() - 5 * 60_000)));
