/*
 * 7.5 GW-2: a 60-second loop in the collab process (started from server/collab.ts). Per workspace, once a day in its time zone:
 * 03:00 purge (expired drive_access_cache rows), 03:30 sweep (a token refresh for Google connections idle 30 days, so a revoked grant
 * shows up as "needs reconnect" before the person misses a file). Both steps are idempotent, so "ran today" is kept in memory and a
 * restart at worst repeats one harmless pass; the sweep's own refresh sets last_used_at, so a checked connection is not picked again.
 * A failed refresh that is not invalid_grant changes nothing. Tokens are never logged or returned. Needs a collab restart to load.
 */
import * as Sentry from "@sentry/node";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "../src/server/db";
import { workspaceMeta } from "../src/server/meetings/core";
import { googleAccessToken } from "../src/server/meetings/platforms";

const MONITOR = { schedule: { type: "interval", value: 1, unit: "minute" }, checkinMargin: 2, maxRuntime: 10 } as const;
export const IDLE_DAYS = 30;
type Deps = { fetch?: typeof fetch };

/** Deletes expired Drive access answers. Returns how many. */
export async function purgeGoogle(now: Date = new Date(), _deps: Deps = {}): Promise<{ accessCache: number }> {
  const gone = await db.delete(schema.driveAccessCache).where(lt(schema.driveAccessCache.expiresAt, now)).returning({ id: schema.driveAccessCache.id });
  return { accessCache: gone.length };
}

/** One refresh check per idle connected Google connection (of `workspaceId`, or all). The refresh itself marks invalid_grant. */
export async function sweepGoogleConnections(now: Date = new Date(), deps: Deps & { workspaceId?: string } = {}): Promise<{ checked: number; broken: number }> {
  const uc = schema.userConnections;
  const cutoff = new Date(now.getTime() - IDLE_DAYS * 86_400_000);
  const rows = await db
    .select({ workspaceId: uc.workspaceId, userId: uc.userId, email: schema.users.email, id: uc.id })
    .from(uc)
    .innerJoin(schema.users, eq(schema.users.id, uc.userId))
    .where(and(eq(uc.provider, "google"), eq(uc.status, "connected"), deps.workspaceId ? eq(uc.workspaceId, deps.workspaceId) : undefined, or(lt(uc.lastUsedAt, cutoff), and(isNull(uc.lastUsedAt), lt(uc.connectedAt, cutoff)))));
  let broken = 0;
  for (const r of rows) {
    const t = await googleAccessToken({ workspaceId: r.workspaceId, userId: r.userId, email: r.email }, deps.fetch ?? fetch);
    if (!t.ok && t.reason === "needs_connection") broken++;
  }
  return { checked: rows.length, broken };
}

/** The loop's state: the local date each step last ran, per workspace. `now` and `deps` are the test seam. */
export function createSweepLoop(opts: { now?: () => Date } & Deps = {}) {
  const ran = new Map<string, string>();
  return {
    async tick() {
      const now = (opts.now ?? (() => new Date()))();
      const wss = await db.select({ id: schema.workspaces.id }).from(schema.workspaces).where(sql`true`);
      for (const w of wss) {
        const { timeZone } = await workspaceMeta(w.id);
        const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
        const day = `${p.year}-${p.month}-${p.day}`;
        const minutes = Number(p.hour) * 60 + Number(p.minute);
        if (minutes >= 180 && ran.get(`purge:${w.id}`) !== day) {
          ran.set(`purge:${w.id}`, day);
          await purgeGoogle(now); // the table is shared across workspaces and idempotent, so one pass per workspace is harmless
        }
        if (minutes >= 210 && ran.get(`sweep:${w.id}`) !== day) {
          ran.set(`sweep:${w.id}`, day);
          await sweepGoogleConnections(now, { ...opts, workspaceId: w.id });
        }
      }
    },
  };
}

export function startGoogleSweep(every = 60_000) {
  const loop = createSweepLoop();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await Sentry.withMonitor("pbs-google-sweep", () => loop.tick(), MONITOR);
    } catch (e) {
      console.error("[google-sweep]", e instanceof Error ? e.message : e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, every);
}
