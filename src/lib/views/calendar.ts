/*
 * Pure calendar and timeline helpers (workspace-plan 3B): month/week grids in Monday or Sunday start,
 * placing rows with date ranges or timestamps onto days, and rescheduling while preserving time and span.
 */
import type { Prop, Row } from "@/lib/props/types";
import { parseDate } from "@/lib/props/registry";
import { addDays, dateIn } from "./apply";

const DAY_MS = 86_400_000;
const ms = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

export function dayOfWeek(day: string): number {
  return new Date(ms(day)).getUTCDay(); // 0 = Sunday .. 6 = Saturday
}

export function isWeekend(day: string): boolean {
  const dow = dayOfWeek(day);
  return dow === 0 || dow === 6;
}

export function monthOf(day: string): string {
  return day.slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  return ymd(Date.UTC(y, m - 1 + delta, 1)).slice(0, 7);
}

export function weekStartDay(day: string, start: "monday" | "sunday"): string {
  const dow = dayOfWeek(day);
  const offset = start === "monday" ? (dow + 6) % 7 : dow;
  return addDays(day, -offset);
}

/**
 * Full calendar weeks covering `month` ("YYYY-MM"), starting on Monday or Sunday.
 * Returns 4, 5, or 6 weeks of 7 "YYYY-MM-DD" days each.
 */
export function monthGrid(month: string, start: "monday" | "sunday" = "monday"): { days: string[]; weeks: string[][] } {
  const first = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const last = ymd(Date.UTC(y, m, 0));
  const gridStart = weekStartDay(first, start);
  const gridEnd = addDays(weekStartDay(last, start), 6);
  const days: string[] = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) days.push(d);
  const weeks: string[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return { days, weeks };
}

/** The 7 days of the week containing `day`. */
export function weekGrid(day: string, start: "monday" | "sunday" = "monday"): string[] {
  const s = weekStartDay(day, start);
  return Array.from({ length: 7 }, (_, i) => addDays(s, i));
}

export function weekdayLabels(start: "monday" | "sunday", weekends: boolean): string[] {
  const all = start === "monday" ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return weekends ? all : all.filter((d) => d !== "Sat" && d !== "Sun");
}

/** Reads a row's start/end calendar dates ("YYYY-MM-DD") from a date or timestamp property. */
export function rowDateSpan(row: Pick<Row, "props" | "computed" | "meta">, prop: Pick<Prop, "id" | "type">, tz = "Asia/Kolkata"): { start: string; end: string } | null {
  if (prop.type === "created_time" || prop.type === "edited_time") {
    const raw = prop.type === "created_time" ? row.meta?.createdAt : row.meta?.editedAt;
    if (typeof raw !== "string") return null;
    const d = dateIn(raw, tz);
    return { start: d, end: d };
  }
  const raw = prop.type === "formula" || prop.type === "rollup" ? row.computed?.[prop.id] : row.props[prop.id];
  if (raw && typeof raw === "object" && "start" in raw && typeof (raw as { start: unknown }).start === "string") {
    const r = raw as { start: string; end?: string };
    const s = r.start.slice(0, 10);
    const e = r.end ? r.end.slice(0, 10) : s;
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? { start: s, end: e >= s ? e : s } : null;
  }
  const p = parseDate(raw);
  if (!p) return null;
  const s = p.start.slice(0, 10);
  const e = p.end ? p.end.slice(0, 10) : s;
  return { start: s, end: e >= s ? e : s };
}

export type DayEntry<R> = { row: R; start: string; end: string; isStart: boolean; isEnd: boolean };

/** Maps each visible calendar day to the rows spanning it. */
export function placeRowsOnDays<R extends Pick<Row, "id" | "props" | "computed" | "meta">>(
  rows: R[],
  prop: Pick<Prop, "id" | "type">,
  visibleDays: string[],
  tz = "Asia/Kolkata",
): Map<string, DayEntry<R>[]> {
  const byDay = new Map<string, DayEntry<R>[]>(visibleDays.map((d) => [d, []]));
  if (!visibleDays.length) return byDay;
  const minDay = visibleDays[0];
  const maxDay = visibleDays[visibleDays.length - 1];
  for (const row of rows) {
    const span = rowDateSpan(row, prop, tz);
    if (!span || span.end < minDay || span.start > maxDay) continue;
    for (const day of visibleDays) {
      if (day >= span.start && day <= span.end) {
        byDay.get(day)!.push({ row, start: span.start, end: span.end, isStart: day === span.start, isEnd: day === span.end });
      }
    }
  }
  return byDay;
}

/** Moves a date (or date range) so its start lands on `targetDay`, preserving time of day and span length. */
export function rescheduleDate(currentValue: unknown, targetDay: string): string {
  const p = parseDate(currentValue);
  if (!p) return targetDay;
  const startDay = p.start.slice(0, 10);
  const startTime = p.time ? p.start.slice(10) : "";
  const nextStart = `${targetDay}${startTime}`;
  if (!p.end) return nextStart;
  const deltaDays = Math.round((ms(targetDay) - ms(startDay)) / DAY_MS);
  const endDay = addDays(p.end.slice(0, 10), deltaDays);
  const endTime = p.time ? p.end.slice(10) : "";
  return `${nextStart}/${endDay}${endTime}`;
}

/**
 * TB-3 and TB-16: an edge dragged to `day` changes the first or the last day and keeps the times. An edge never passes the other
 * end, and a range pulled back to one day becomes a single date.
 */
export function resizeDate(currentValue: unknown, edge: "start" | "end", day: string): string {
  const p = parseDate(currentValue);
  if (!p) return day;
  const first = p.start.slice(0, 10);
  const last = (p.end ?? p.start).slice(0, 10);
  const from = edge === "start" ? (day > last ? last : day) : first;
  const to = edge === "end" ? (day < first ? first : day) : last;
  const startTime = p.start.slice(10);
  const endTime = (p.end ?? p.start).slice(10);
  return from === to ? `${from}${startTime}` : `${from}${startTime}/${to}${endTime}`;
}

type DateColumn = { id: string; type: string };
/** The separate end column of a bar, if it has one. */
const ownEnd = <P extends DateColumn>(start: DateColumn, end: P | undefined): P | undefined => (end && end.id !== start.id ? end : undefined);

/** TB-16: whether a bar has a handle on this edge. An end read from a Created or Edited time column can't be written. */
export function canResizeBar(side: "start" | "end", start: DateColumn, end: DateColumn | undefined): boolean {
  return start.type === "date" && (side === "start" || !ownEnd(start, end) || end!.type === "date");
}

/**
 * TB-16: what an edge of a timeline bar dragged `days` days writes: one column and its value. `span` is the bar, `values`
 * the row's cells. The right edge writes the end column when the bar has one, else the start column, which holds the range.
 */
export function resizeBar(values: Record<string, unknown>, start: DateColumn, end: DateColumn | undefined, span: { start: string; end: string }, side: "start" | "end", days: number): { propId: string; value: string } | null {
  if (!canResizeBar(side, start, end)) return null;
  const own = ownEnd(start, end);
  let day = addDays(side === "start" ? span.start : span.end, days);
  // With a separate end column, neither edge passes the other one.
  if (own) day = side === "start" ? (day > span.end ? span.end : day) : day < span.start ? span.start : day;
  const column = side === "end" && own ? own : start;
  const current = values[column.id];
  // A range in that column changes at the dragged edge; with two columns a single date is just moved.
  const value = own && !parseDate(current)?.end ? rescheduleDate(current, day) : resizeDate(current, side, day);
  return { propId: column.id, value };
}

/**
 * A calendar drop (M2): a card grabbed on `grabbedDay` (any day of its range) and dropped on `dropDay` moves the
 * whole value by dropDay - grabbedDay, keeping times and span. No grabbed day: its start lands on `dropDay`.
 */
export function dropDate(currentValue: unknown, dropDay: string, grabbedDay?: string): string {
  const p = parseDate(currentValue);
  if (!p || !grabbedDay) return rescheduleDate(currentValue, dropDay);
  return rescheduleDate(currentValue, addDays(p.start.slice(0, 10), daysBetween(grabbedDay, dropDay)));
}

/** Shifts a date (or date range) by `deltaDays`, or sets a single-day value if none exists. */
export function shiftDateValue(currentValue: unknown, deltaDays: number, fallbackDay: string): string {
  const p = parseDate(currentValue);
  if (!p) return fallbackDay;
  return rescheduleDate(currentValue, addDays(p.start.slice(0, 10), deltaDays));
}

export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY_MS);

export const todayIn = (tz = "Asia/Kolkata", now = new Date()) => dateIn(now, tz);

export function formatMonthHeading(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
}

export function formatDayNumber(day: string): string {
  return String(Number(day.slice(8, 10)));
}

export function formatShortDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${pad(d)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
}

/* ── Timeline (TB-16, M4): the server sends only rows whose bars touch the window on screen. ── */

type TlZoom = "day" | "week" | "month" | "quarter" | "year";
/** Days loaded per zoom level; the window starts a quarter of the way before the anchor day. */
const TL_DAYS: Record<TlZoom, number> = { day: 92, week: 183, month: 366, quarter: 1096, year: 3653 };

export function timelineWindow(zoom: TlZoom, anchor: string): { start: string; end: string } {
  const len = TL_DAYS[zoom] ?? TL_DAYS.month;
  const start = addDays(anchor, -Math.round(len / 4));
  return { start, end: addDays(start, len - 1) };
}

/** The timeline's start and end columns, as TimelineView picks them (stale ids fall back to defaults). */
export function timelineProps<P extends Pick<Prop, "id" | "type" | "name">>(tl: { startPropId?: string; endPropId?: string } | undefined, props: P[]): { start?: P; end?: P } {
  const dates = props.filter((p) => p.type === "date" || p.type === "created_time" || p.type === "edited_time");
  const start = dates.find((p) => p.id === tl?.startPropId) ?? dates.find((p) => /start/i.test(p.name)) ?? dates.find((p) => p.type === "date") ?? dates[0];
  const end = tl?.startPropId && dates.some((p) => p.id === tl.startPropId) ? dates.find((p) => p.id === tl.endPropId) : dates.find((p) => /end|due/i.test(p.name) && p.id !== start?.id);
  return { start, end };
}

/** A row's bar: start column's start to end column's end (when that isn't before the start). */
export function timelineSpan(row: Pick<Row, "props" | "computed" | "meta">, start: Pick<Prop, "id" | "type">, end?: Pick<Prop, "id" | "type">, tz = "Asia/Kolkata"): { start: string; end: string } | null {
  const s = rowDateSpan(row, start, tz);
  if (!s) return null;
  const e = end ? rowDateSpan(row, end, tz) : null;
  return { start: s.start, end: e && e.end >= s.start ? e.end : s.end };
}

/** The timeline's dependency column: the chosen relation, else the "blocked by" one, as TimelineView draws its lines. */
export function timelineDep<P extends Pick<Prop, "id" | "type" | "name" | "config">>(tl: { depPropId?: string } | undefined, props: P[]): P | undefined {
  const rel = props.filter((p) => p.type === "relation");
  return rel.find((p) => p.id === tl?.depPropId) ?? rel.find((p) => p.config?.relation?.blockedBy) ?? rel.find((p) => /block/i.test(p.name));
}

/** Rows a timeline asks for at a time, and undated rows a table's calendar does (both "Load more" from there). */
export const TIMELINE_PAGE = 100;
export const UNDATED_PAGE = 50;
/** The `shown` key that pages a calendar's undated rows. */
export const UNDATED = "undated";
