/*
 * 7.4 decision 6: the calendar commands in ⌘K. Data only, so the palette owns icons and running them.
 * The Calendar page reads these query params: ?new=1 (quick create open), ?date=YYYY-MM-DD, ?view=day|week|month|agenda.
 */
import type { NewItemDraft } from "@/lib/calendar/contracts";

export type CalendarCommand = { id: string; label: string; href: string };

export const CALENDAR_VIEWS = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
  ["agenda", "Agenda"],
] as const;

export const calendarDateHref = (ymd: string) => `/calendar?date=${ymd}`;

export const CALENDAR_COMMANDS: CalendarCommand[] = [
  { id: "cal-new", label: "New event", href: "/calendar?new=1" },
  ...CALENDAR_VIEWS.map(([v, label]) => ({ id: `cal-view-${v}`, label: `Switch view: ${label}`, href: `/calendar?view=${v}` })),
];
/** "Go to date…" is not a link: choosing it asks for the date in the palette itself. */
export const GO_TO_DATE_PREFIX = "go to date";

const dayLabel = (ymd: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${ymd}T12:00:00Z`)).replace(",", "");

/** "Go to Thu 24 Dec" for a YYYY-MM-DD. */
export const dateCommandLabel = (ymd: string) => `Go to ${dayLabel(ymd)}`;

/** The "when" half of "Create event: Lunch · Tue 22 Dec, 13:00–14:00", in the person's zone. */
export function describeWhen(draft: NewItemDraft, zone: string): string {
  if (draft.allDay) return `${dayLabel(draft.start)}, all day`;
  const f = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", ...o }).format(new Date(iso));
  const day = f(draft.start, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
  const clock = (iso: string) => f(iso, { hour: "2-digit", minute: "2-digit" });
  return `${day}, ${clock(draft.start)}–${clock(draft.end)}`;
}
