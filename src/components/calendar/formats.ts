/*
 * 7.8 GP-13: dates and times on the calendar screens. The calendar's own zone and week start (calendar preferences) keep winning:
 * the person's general time zone is dropped, and only their date and time format (with language and digits) is taken.
 */
import { useMemo } from "react";
import { useUserLocale } from "@/i18n/user-locale";
import type { UserLocale } from "@/lib/format";

export const withoutZone = ({ timeZone: _ignored, ...loc }: UserLocale): UserLocale => loc;
export const useCalendarLocale = () => {
  const loc = useUserLocale();
  return useMemo(() => withoutZone(loc), [loc]);
};
/** The calendar screens format as en-GB, in the zone given (dates without a time: UTC). */
export const gb = (timeZone = "UTC") => ({ locale: "en-GB", timeZone });

/** The first of a month reads "1 Jan". `text` is the day number in the calendar's zone; `date` is that day's midnight there. */
export const monthStartLabel = (date: Date, text: string, timeZone: string) =>
  text === "1" ? `1 ${new Intl.DateTimeFormat("en", { month: "short", timeZone }).format(date)}` : text;

/*
 * The grid's hour labels and event times. Nothing chosen: what it always showed (24-hour events, "10 AM" labels).
 * A chosen 12-hour or 24-hour clock applies to both, as it does in the agenda and the event drawer.
 */
export function gridClock({ timeFormat }: UserLocale) {
  const h23 = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  const event = { hour: "2-digit", minute: "2-digit" } as const;
  return {
    eventTimeFormat: timeFormat === "24h" ? h23 : timeFormat === "12h" ? ({ ...event, hourCycle: "h12" } as const) : ({ ...event, hour12: false } as const),
    slotHeaderFormat: timeFormat === "24h" ? h23 : ({ hour: "numeric", hour12: true } as const),
    /** A second-zone time from "HH:mm". */
    zoneHour(time: string) {
      if (timeFormat === "24h") return time;
      const h = +time.slice(0, 2);
      return `${h % 12 || 12}${time.slice(2) === ":00" ? "" : time.slice(2)} ${h < 12 ? "AM" : "PM"}`;
    },
  };
}

/** "10 AM" or "22:00" from the grid's slot label as minutes since midnight, or null. */
export function slotMinutes(text: string) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(text.trim());
  if (!m || (!m[2] && !m[3])) return null;
  const h = m[3] ? (+m[1] % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0) : +m[1];
  return h * 60 + +(m[2] ?? 0);
}
