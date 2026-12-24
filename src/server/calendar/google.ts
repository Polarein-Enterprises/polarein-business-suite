/*
 * 7.4 Google Calendar calls. One wrapper, `calendarFetch`, sits on the person's Google connection from 7.3
 * (`googleAccessToken` in ../meetings/platforms.ts: refresh, invalid_grant marks the connection expired) and adds:
 * - retry with backoff on 429, 5xx and network errors: 10 s, 30 s, 2 min, 10 min, five tries in all, then GoogleUnavailable;
 * - a 401 from Google marks the connection as needing a reconnect (status "expired", the same state 7.3 uses) and throws GoogleReconnect.
 * Every other status (404, 409, 410, 412 ...) comes back as a Response for the caller to read. `fetch`, `sleep` and the two
 * connection helpers are injectable so tests never touch the network or the clock. No "server-only": the collab process loads this too.
 * The loop itself is shared with Drive (../google/fetch.ts); only the timings and the messages are Calendar's.
 */
import { GoogleReconnect, GoogleUnavailable, googleFetch, type GoogleFetchDeps } from "../google/fetch";
import type { PlatformCtx } from "../meetings/platforms";

export { GoogleReconnect, GoogleUnavailable };
export const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
export const BACKOFF_MS = [10_000, 30_000, 120_000, 600_000] as const;
export const MAX_TRIES = BACKOFF_MS.length + 1;
/** Waits while a person is looking at the screen; the long ones are for the background sync. */
export const INTERACTIVE_BACKOFF_MS = [500, 1500] as const;
export type CalendarFetchDeps = GoogleFetchDeps & { backoffMs?: readonly number[] };

/** `path` is relative to the Calendar API ("/calendars/primary/events") or a full https://www.googleapis.com/ URL. JSON bodies: pass `json`. */
export function calendarFetch(ctx: PlatformCtx, path: string, init: Omit<RequestInit, "body" | "signal"> & { json?: unknown; body?: BodyInit } = {}, deps: CalendarFetchDeps = {}): Promise<Response> {
  return googleFetch(ctx, path.startsWith("https://") ? path : `${CALENDAR_API}${path}`, init, deps, { backoffMs: deps.backoffMs ?? BACKOFF_MS, unavailable: (why) => new GoogleUnavailable(why), reconnect: (why) => new GoogleReconnect(why) });
}
