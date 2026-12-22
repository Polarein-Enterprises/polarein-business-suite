/*
 * 7.4 Calendar, inbound (PBS-7.4.1 server half, PBS-7.4.7): Google events into the cache, in the collab process.
 * A tick every minute: removal sweep, new connections, then the poll of calendars older than CALENDAR_POLL_MINUTES (default 3).
 * Hourly: renew Google notification channels. Daily: purge deleted events, refresh calendar lists. Sundays 03:00 UTC: roll the
 * sync window. Every step is caught and logged, so nothing here can crash collab; a restart loses nothing because all state is in Postgres.
 */
import * as Sentry from "@sentry/node";

const MINUTE = 60_000;
const guard = (name: string, fn: () => Promise<unknown>) => fn().catch((e) => console.error(`[calendar-sync] ${name}`, e instanceof Error ? e.message : e));

export function startCalendarSync(): void {
  let lastHour = 0;
  let lastDay = 0;
  let lastRoll: string | null = null;
  const tick = async () => {
    // Ticks may overlap: one person's backoff (minutes) must not hold up everyone else's calendar.
    try {
      const sync = await import("../src/server/calendar/sync");
      const now = Date.now();
      await Sentry.withMonitor("pbs-calendar-sync", () => guard("tick", () => sync.calendarSyncTick()), { schedule: { type: "interval", value: 1, unit: "minute" }, checkinMargin: 3, maxRuntime: 10 });
      if (now - lastHour >= 60 * MINUTE) {
        lastHour = now;
        await guard("watches", () => sync.renewCalendarWatches());
      }
      if (now - lastDay >= 24 * 60 * MINUTE) {
        lastDay = now;
        await guard("purge", () => sync.purgeCalendarCache());
        await guard("lists", () => sync.syncAllCalendarLists());
      }
      const key = sync.rollKey(new Date());
      if (key && key !== lastRoll) {
        lastRoll = key;
        void guard("roll", () => sync.rollSyncWindow()); // takes an hour by design; does not hold the tick
      }
    } catch (e) {
      console.error("[calendar-sync]", e instanceof Error ? e.message : e);
    }
  };
  void tick();
  setInterval(tick, MINUTE).unref?.();
}
