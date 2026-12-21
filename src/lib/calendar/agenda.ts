/*
 * 7.4 Calendar: pure grouping for the phone agenda, the desktop Agenda view and My day (PBS-7.4.11). No React, no FullCalendar,
 * so it runs in tsx --test. Days are always the viewer's zone (D1), never the browser's.
 */
import type { CalendarItemData } from "@/components/calendar/CalendarItem";

/** An item as the agenda draws it: the grid item plus what only a list needs. */
export type AgendaItem = CalendarItemData & {
  /** A safeHref-checked Meet or meeting link; "Join" appears only when this is set. */
  joinUrl?: string;
  /** "Google Calendar", a table name, "Meeting": the grey line under the title. */
  sourceLine?: string;
  /** Tables only: true when the row's Status is in the Complete group, null when the table has no Status (decision D16). */
  done?: boolean | null;
};
export type AgendaDay = { date: string; today: boolean; items: AgendaItem[] };

/** "Join" shows from this long before the start (CA-11, decision 8). */
export const JOIN_LEAD_MS = 15 * 60_000;
const DEFAULT_LENGTH_MS = 60 * 60_000;

const ymdFormat = new Map<string, Intl.DateTimeFormat>();
/** "2026-12-21" for an instant in `timeZone`. */
export function ymdIn(instant: string | number | Date, timeZone: string): string {
  let f = ymdFormat.get(timeZone);
  if (!f) ymdFormat.set(timeZone, (f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })));
  return f.format(new Date(instant));
}

export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** First and last day (inclusive) an item touches, in `timeZone`. All-day ends are exclusive; a timed item ending at midnight stops the day before. */
export function itemDays(item: Pick<CalendarItemData, "start" | "end" | "allDay">, timeZone: string): { first: string; last: string } {
  if (item.allDay) {
    const first = item.start.slice(0, 10);
    const endEx = item.end?.slice(0, 10);
    return { first, last: endEx && endEx > first ? addDays(endEx, -1) : first };
  }
  const first = ymdIn(item.start, timeZone);
  if (!item.end) return { first, last: first };
  const endMs = Date.parse(item.end);
  const last = ymdIn(endMs > Date.parse(item.start) ? endMs - 1 : endMs, timeZone);
  return { first, last: last < first ? first : last };
}

/** All-day first (by title), then timed by start. */
export function sortDay(items: AgendaItem[]): AgendaItem[] {
  const key = (i: AgendaItem) => (i.allDay ? Number.NEGATIVE_INFINITY : Date.parse(i.start));
  return [...items].sort((a, b) => key(a) - key(b) || a.title.localeCompare(b.title));
}

/** Days from..to (inclusive) that have items, plus today even when empty; a multi-day item appears on each day it covers. */
export function groupByDay(items: AgendaItem[], timeZone: string, today: string, range: { from: string; to: string }): AgendaDay[] {
  const byDay = new Map<string, AgendaItem[]>();
  for (const item of items) {
    const { first, last } = itemDays(item, timeZone);
    for (let d = first < range.from ? range.from : first; d <= last && d <= range.to; d = addDays(d, 1)) {
      const list = byDay.get(d) ?? [];
      list.push(item);
      byDay.set(d, list);
    }
  }
  if (today >= range.from && today <= range.to && !byDay.has(today)) byDay.set(today, []);
  return [...byDay.keys()].sort().map((date) => ({ date, today: date === today, items: sortDay(byDay.get(date)!) }));
}

/** Days in [from, to] with at least one item: the dots on the week strip. */
export function busyDays(items: AgendaItem[], timeZone: string, range: { from: string; to: string }): Set<string> {
  return new Set(groupByDay(items, timeZone, "", range).filter((d) => d.items.length).map((d) => d.date));
}

/** "Join" rule: a Meet event or a meeting with a link, timed, not declined, from 15 minutes before the start until it ends. */
export function joinVisible(item: AgendaItem, nowMs: number): boolean {
  if (!item.joinUrl || item.allDay || item.declined) return false;
  if (!(item.meet || item.kind === "meeting")) return false;
  const start = Date.parse(item.start);
  const end = item.end ? Date.parse(item.end) : start + DEFAULT_LENGTH_MS;
  return nowMs >= start - JOIN_LEAD_MS && nowMs < Math.max(end, start + 1);
}

/** The instant a local day starts in `timeZone` (for range requests: Range is instants). */
export function dayStart(ymd: string, timeZone: string): string {
  const guess = Date.parse(`${ymd}T00:00:00Z`);
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t); // second pass handles a zone whose offset changes within the day
  return new Date(t).toISOString();
}

/** Monday of the week that holds `ymd`. */
export function weekStart(ymd: string): string {
  return addDays(ymd, -((new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7));
}
