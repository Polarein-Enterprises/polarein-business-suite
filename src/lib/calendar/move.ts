/*
 * 7.4 CA-3: the pure rules for moving a table row's date from the calendar (PBS-7.4.3). A stored date is a wall-clock "point" in the
 * workspace zone ("2026-12-15" or "2026-12-15T14:00", src/lib/props/registry.ts); the grid speaks instants in the viewer's zone and
 * all-day dates. Nothing here touches the database, so move.test.ts covers every rule.
 */
import { refusalDigest } from "../refusal";
import type { MoveInput } from "./contracts";
import { zonedToUtc } from "../reminders";

export type Point = string;
export type Span = { start: Point; end: Point | null };
export type ItemTimes = { start: string; end?: string; allDay: boolean };

export class MoveError extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
  constructor(public code: "VALIDATION" | "CONFLICT", message: string) {
    super(message);
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const hasTime = (p: Point) => p.length > 10;
const dayMs = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
const addDays = (d: string, n: number) => new Date(dayMs(d) + n * 86_400_000).toISOString().slice(0, 10);
const wallMs = (p: Point) => Date.parse(hasTime(p) ? `${p}:00Z` : `${p}T00:00:00Z`);
const wallStr = (ms: number): Point => new Date(ms).toISOString().slice(0, 16);

type Parts = Record<string, number>;
const parts = (ms: number, tz: string): Parts =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(ms))
      .filter((x) => x.type !== "literal")
      .map((x) => [x.type, Number(x.value)]),
  );
const pad = (n: number) => String(n).padStart(2, "0");

/** An instant as the wall-clock point in `tz` ("2026-12-15T14:00"). */
export function wallOf(instant: string, tz: string): Point {
  const p = parts(Date.parse(instant), tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** A wall-clock point in `wsTz` as an ISO instant written with `viewTz`'s offset ("2026-12-15T14:00:00+05:30"). Dates stay dates. */
export function pointToIso(point: Point, wsTz: string, viewTz: string): string {
  if (!hasTime(point)) return point;
  const at = zonedToUtc(point, wsTz);
  if (!at) return point;
  const p = parts(at.getTime(), viewTz);
  const off = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
  const sign = off < 0 ? "-" : "+";
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/**
 * A stored span as the grid draws it. All-day: end is exclusive (Google's rule), so an inclusive stored end gets one more day.
 * An end before the start is dropped (the row shows on its start day only); a timed row with no end takes the grid's default length.
 */
export function spanToItem(span: Span, wsTz: string, viewTz: string): ItemTimes {
  const { start, end } = span;
  const allDay = !hasTime(start);
  const ok = end && wallMs(end) >= wallMs(start) ? end : null;
  if (allDay) return { start, end: ok ? addDays(ok, 1) : undefined, allDay };
  return { start: pointToIso(start, wsTz, viewTz), end: ok && hasTime(ok) ? pointToIso(ok, wsTz, viewTz) : undefined, allDay };
}

/** The same thing as a comparable key, so a stale `previous` is told from the real value whatever zone either side wrote. */
const moment = (iso: string, allDay: boolean) => (allDay ? iso.slice(0, 10) : String(Date.parse(iso)));

/** True when what the client last saw (`previous`) still is what the row holds. */
export function matchesPrevious(current: ItemTimes, previous: MoveInput["previous"]): boolean {
  if (current.allDay !== previous.allDay) return false;
  if (moment(current.start, current.allDay) !== moment(previous.start, previous.allDay)) return false;
  if (current.end && previous.end && moment(current.end, current.allDay) !== moment(previous.end, previous.allDay)) return false;
  return true;
}

/**
 * The new stored span for a drop. `canTime` is whether the start field holds times; `hasEnd` whether the source has an end (a range
 * field or an end field). Move keeps the length; resize (same start, different end) changes the end only.
 */
export function planMove(current: Span, move: MoveInput, o: { wsTz: string; canTime: boolean; hasEnd: boolean }): Span {
  const { start, end } = current;
  const resize = move.previous.start === move.start && (move.end ?? null) !== (move.previous.end ?? null);
  if (resize && !o.hasEnd) throw new MoveError("VALIDATION", "This table item has no end date to change.");
  if (!move.allDay && !o.canTime) throw new MoveError("VALIDATION", "This field holds dates only.");

  const dropStart: Point = move.allDay ? move.start.slice(0, 10) : wallOf(move.start, o.wsTz);
  if (move.allDay && !DAY.test(dropStart)) throw new MoveError("VALIDATION", "That date isn't valid.");

  if (resize) {
    if (!move.end) throw new MoveError("VALIDATION", "Give the new end.");
    // All-day ends are exclusive on the grid, inclusive in the table.
    const newEnd: Point = move.allDay ? addDays(move.end.slice(0, 10), -1) : wallOf(move.end, o.wsTz);
    if (wallMs(newEnd) < wallMs(start)) throw new MoveError("VALIDATION", "The end can't be before the start.");
    return { start, end: hasTime(start) && !hasTime(newEnd) ? `${newEnd}T${start.slice(11)}` : !hasTime(start) ? newEnd.slice(0, 10) : newEnd };
  }

  let newStart: Point;
  let shift: (p: Point) => Point;
  if (move.allDay) {
    // An all-day drop keeps the time of day the row had.
    const days = Math.round((dayMs(dropStart) - dayMs(start)) / 86_400_000);
    newStart = hasTime(start) ? `${dropStart}T${start.slice(11)}` : dropStart;
    shift = (p) => (hasTime(p) ? `${addDays(p, days)}T${p.slice(11)}` : addDays(p, days));
  } else if (hasTime(start)) {
    const delta = wallMs(dropStart) - wallMs(start);
    newStart = dropStart;
    shift = (p) => (hasTime(p) ? wallStr(wallMs(p) + delta) : addDays(p, Math.round(delta / 86_400_000)));
  } else {
    // A date-only value dropped on a time slot of a field that can hold times: it gets that time; an end, if any, becomes an hour later.
    newStart = dropStart;
    shift = () => wallStr(wallMs(dropStart) + 60 * 60_000);
  }
  return { start: newStart, end: end ? shift(end) : null };
}
