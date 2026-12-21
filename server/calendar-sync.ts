/*
 * 7.4 Calendar, inbound: Google events into the cache (PBS-7.4.1 server half, PBS-7.4.7), a poll every CALENDAR_POLL_MINUTES
 * (default 3), weekly window roll, daily purge. Task T1 fills this in. T0: a stub that starts nothing, so the collab process
 * can already import it.
 */
export function startCalendarSync(): void {
  // Intentionally empty until T1.
}
