/*
 * 7.4 decision 6: the calendar commands in ⌘K. Data only, so the palette owns icons and running them.
 * The Calendar page reads these query params: ?new=1 (quick create open), ?date=YYYY-MM-DD, ?view=day|week|month|agenda.
 */
import type { NewItemDraft } from "@/lib/calendar/contracts";
import { formatDate, formatTime, type UserLocale } from "@/lib/format";

export type CalendarCommand = { id: string; label: string; href: string };

export const CALENDAR_VIEWS = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
] as const;

export const calendarDateHref = (ymd: string) => `/calendar?date=${ymd}`;

export const CALENDAR_COMMANDS: CalendarCommand[] = [
  { id: "cal-new", label: "New event", href: "/calendar?new=1" },
  ...CALENDAR_VIEWS.map(([v, label]) => ({ id: `cal-view-${v}`, label: `Switch view: ${label}`, href: `/calendar?view=${v}` })),
];
/** "Go to date…" is not a link: choosing it asks for the date in the palette itself. */
export const GO_TO_DATE_PREFIX = "go to date";

const dayLabel = (ymd: string, loc: UserLocale) => formatDate(ymd, loc, { locale: "en-GB", timeZone: "UTC" }, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");

/** "Go to Thu 24 Dec" for a YYYY-MM-DD; `words` puts the day in the person's language. */
export const dateCommandLabel = (ymd: string, loc: UserLocale, words: (day: string) => string) => words(dayLabel(ymd, loc));

/** The "when" half of "Create event: Lunch · Tue 22 Dec, 13:00–14:00", in the person's zone. */
export function describeWhen(draft: NewItemDraft, zone: string, loc: UserLocale, allDay: (day: string) => string): string {
  if (draft.allDay) return allDay(dayLabel(draft.start, loc));
  // the zone typed times are read in wins over the display time zone
  const own = { ...loc, timeZone: undefined };
  const today = { locale: "en-GB", timeZone: zone };
  const day = formatDate(draft.start, own, today, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
  const clock = (iso: string) => formatTime(iso, own, today, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${day}, ${clock(draft.start)}–${clock(draft.end)}`;
}
