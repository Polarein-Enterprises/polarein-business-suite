"use server";
import { calendarAction } from "./calendar/action";
import { calendarIdSchema, listCalendars, refreshCalendars, setCalendarShown, setDefaultCalendar, shownPatch } from "./calendar/shown";

/** The caller's own Google calendars for the side panel (PBS-7.4.9). */
export async function getGoogleCalendars() {
  return calendarAction((u) => listCalendars(u));
}

/** Show or hide a calendar, set or reset its colour. Colour stays in PBS and is never sent to Google. */
export async function setGoogleCalendarShown(calendarId: string, patch: { isShown?: boolean; colourOverride?: string | null }) {
  return calendarAction((u) => setCalendarShown(u, calendarIdSchema.parse(calendarId), shownPatch.parse(patch)));
}

/** Default calendar for new events; null means the primary calendar. */
export async function setDefaultEventCalendar(calendarId: string | null) {
  return calendarAction((u) => setDefaultCalendar(u, calendarId === null ? null : calendarIdSchema.parse(calendarId)));
}

/** "Refresh calendars": read the list again from Google. */
export async function refreshGoogleCalendars() {
  return calendarAction((u) => refreshCalendars(u));
}
