"use server";
/* 7.4 Calendar page actions (PBS-7.4.1). Each wraps its body in calendarAction (guests FORBIDDEN) and validates with zod in range.ts. */
import { calendarAction } from "./calendar/action";
import { ensureCalendarDefaults, getCalendarRange, getCalendarSetup, refreshCalendarNow, updateCalendarPrefs } from "./calendar/range";

export async function getCalendarSetupAction() {
  return calendarAction((user) => getCalendarSetup(user));
}
export async function ensureCalendarDefaultsAction() {
  return calendarAction((user) => ensureCalendarDefaults(user));
}
export async function getCalendarRangeAction(range: { from: string; to: string }) {
  return calendarAction((user) => getCalendarRange(user, range));
}
export async function updateCalendarPrefsAction(patch: unknown) {
  return calendarAction((user) => updateCalendarPrefs(user, patch));
}
export async function refreshCalendarNowAction() {
  return calendarAction((user) => refreshCalendarNow(user));
}
