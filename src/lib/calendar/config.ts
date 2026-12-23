/* 7.4 Calendar constants (build plan D13, section 3). Server constants and env only; no user-facing settings for these. */

/** The Google events cache holds this many days back and ahead of today, rolled weekly. */
export const WINDOW_DAYS_BACK = 90;
export const WINDOW_DAYS_AHEAD = 400;
/** One range request covers at most this many days. */
export const MAX_RANGE_DAYS = 62;
/** Events per range, and items per table source; past either the page shows a banner. */
export const MAX_EVENTS_PER_RANGE = 2000;
export const MAX_ITEMS_PER_SOURCE = 1000;
/** Google calendars one person can show at once. */
export const MAX_SHOWN_CALENDARS = 25;
/** People on the Team calendar. */
export const MAX_TEAM_PEOPLE = 10;
/** Every table source loads in parallel with this limit each. */
export const SOURCE_TIMEOUT_MS = 4000;

const DEFAULT_POLL_MINUTES = 3;
/** Inbound poll interval from CALENDAR_POLL_MINUTES (default 3); anything not a positive number falls back. */
export function pollMinutes(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.CALENDAR_POLL_MINUTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_POLL_MINUTES;
}
/** Google notifications are used only when this address is set (empty means polling only). */
export const webhookUrl = (env: Record<string, string | undefined> = process.env) => env.CALENDAR_WEBHOOK_URL?.trim() || null;

/** With PBS_DEV_AUTOLOGIN (the local install) nobody signs in, so there is no session to see: this person counts as seen. */
export const autologinEmail = (env: Record<string, string | undefined> = process.env) => (env.PBS_DEV_AUTOLOGIN === "1" && env.PBS_DEV_USER_EMAIL?.trim().toLowerCase()) || null;
