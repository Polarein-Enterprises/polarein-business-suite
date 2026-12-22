"use server";
/* 7.4 decision 6: tells ⌘K whether to show calendar commands (not for guests) and which zone typed times are read in (D1). */
import { calendarAction } from "./calendar/action";
import { calendarZone } from "./calendar/page-gate";

export async function calendarPaletteContext() {
  return calendarAction(async (user) => ({ zone: await calendarZone(user) }));
}
