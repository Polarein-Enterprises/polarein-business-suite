"use client";
import type { CalendarItemData } from "./CalendarItem";

/** Phone agenda under 768 px: Today | Week, week strip, Join, "+" (PBS-7.4.11, task T11). Stub until T11. */
export function PhoneAgenda(_: { items: CalendarItemData[]; timeZone: string; onOpen: (item: CalendarItemData) => void; onCreate: () => void; onRange: (from: string, to: string) => void }) {
  return null;
}
