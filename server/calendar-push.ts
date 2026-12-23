/*
 * 7.4 Calendar, outbound (PBS-7.4.5, 7.4.7): a 60-second loop in the collab process (started from server/collab.ts).
 * Each tick: pick up rows changed since the last one and queue them, push what is due (fresh items only), every 5th tick
 * sweep everything due (backoffs, expired leases of a killed worker), and once a night per calendar reconcile with Google.
 * An error in a tick is logged and never reaches collab. The logic is in src/server/calendar/push.ts.
 */
import * as Sentry from "@sentry/node";
import { and, eq, isNull, or, lt, sql } from "drizzle-orm";
import { db, schema } from "../src/server/db";
import { workspaceMeta } from "../src/server/meetings/core";
import { drainPushQueue, pickUpChanges, reconcilePushCalendar, sweepPushQueue, type PushDeps } from "../src/server/calendar/push";

const MONITOR = { schedule: { type: "interval", value: 1, unit: "minute" }, checkinMargin: 2, maxRuntime: 5 } as const;
export const SWEEP_EVERY_TICKS = 5;
const NIGHT_HOURS = [2, 3, 4, 5];
const DAY_MS = 86_400_000;

/** A loop with its own state. `deps` is the test seam (fake Google, fake clock, no pacing). */
export function createPushLoop(deps: PushDeps = {}) {
  const now = () => (deps.now ?? (() => new Date()))();
  let since = new Date(now().getTime() - DAY_MS); // after a restart, catch up on the last day; every step is idempotent
  let ticks = 0;
  return {
    async tick() {
      ticks++;
      const picked = await pickUpChanges(since, deps);
      since = picked.next;
      await drainPushQueue({ fresh: true }, deps);
      if (ticks % SWEEP_EVERY_TICKS === 0) await sweepPushQueue(deps);
      await nightly();
    },
  };

  /** One calendar per tick: never checked, or not for 23 hours and it is night in the workspace. */
  async function nightly() {
    const t = now();
    const due = await db.select().from(schema.calendarPushCalendars).where(and(isNull(schema.calendarPushCalendars.deletedAt), deps.workspaceId ? eq(schema.calendarPushCalendars.workspaceId, deps.workspaceId) : undefined, eq(schema.calendarPushCalendars.status, "active"), sql`exists (select 1 from workspaces w where w.id = ${schema.calendarPushCalendars.workspaceId} and w.deleted_at is null)`, or(isNull(schema.calendarPushCalendars.lastReconciledAt), lt(schema.calendarPushCalendars.lastReconciledAt, new Date(t.getTime() - 23 * 3600_000)))));
    for (const cal of due) {
      if (cal.lastReconciledAt) {
        const tz = (await workspaceMeta(cal.workspaceId)).timeZone;
        const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(t));
        if (!NIGHT_HOURS.includes(hour)) continue;
      }
      await (await import("../src/server/calendar/push-calendars")).reconcilePushAcl(cal.id, { ...deps, google: { backoffMs: (await import("../src/server/calendar/google")).BACKOFF_MS, ...deps?.google } }).catch((e) => console.error("[calendar-push] sharing", e instanceof Error ? e.message : e));
      await reconcilePushCalendar(cal.id, deps);
      return;
    }
  }
}

export function startCalendarPush(every = 60_000) {
  const loop = createPushLoop();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await Sentry.withMonitor("pbs-calendar-push", () => loop.tick(), MONITOR);
    } catch (e) {
      console.error("[calendar-push]", e instanceof Error ? e.message : e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, every);
}
