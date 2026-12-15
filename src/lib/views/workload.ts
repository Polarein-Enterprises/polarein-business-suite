/*
 * 7.2.19 workload view (PRD TB-20): open work per person per day or week. Pure, shared by WorkloadView and tests.
 * Rows come in already filtered by applyView (the view's filters and search); this resolves the settings, drops
 * rows that aren't open, and buckets the rest by person and column. A date range counts on every day it spans and
 * spreads its effort evenly over them. Weeks start on Monday; dates are "YYYY-MM-DD" in the workspace time zone.
 */
import type { Prop, Row } from "@/lib/props/types";
import { addDays } from "./apply";
import { daysBetween, isWeekend, rowDateSpan, timelineProps, weekStartDay } from "./calendar";
import { kindOf, type ViewSpec } from "./spec";

type P = Pick<Prop, "id" | "name" | "type" | "options"> & { config?: Prop["config"] };
type R = Pick<Row, "id" | "props" | "computed" | "meta">;

export type WorkloadUnit = "day" | "week";
export type Workload = {
  person?: P;
  date?: P;
  effort?: P;
  /** Status or checkbox that marks a row done; none means every row counts. */
  open?: P;
  unit: WorkloadUnit;
  weeks: number;
  capacity: Record<string, number>;
  /** Per-person override of a week's capacity (otherwise WEEK_DAYS × the day's). */
  weekCapacity: Record<string, number>;
  /** False: no Sat/Sun columns, and a range's effort spreads over its working days only. */
  weekends: boolean;
};
export type Column = { key: string; start: string; end: string };
export type Cell<T> = { rows: T[]; load: number; capacity: number; over: boolean };
/** A person's row; key "" is rows with nobody assigned (never flagged). */
export type Lane<T> = { key: string; cells: Record<string, Cell<T>>; total: number };

export const UNASSIGNED = "";
export const DEFAULT_HOURS = 8;
export const DEFAULT_ITEMS = 5;
/** Working days a week's capacity covers. */
export const WEEK_DAYS = 5;

const PERSON = new Set(["person", "created_by", "edited_by"]);
export const isEffortProp = (p: P) => (p.type === "number" || p.type === "duration" || p.type === "formula" || p.type === "rollup") && kindOf({ type: p.type, config: p.config ?? {} }) === "number";

/** The settings with stale or missing property ids replaced by the first fitting property (status for "open"). */
export function resolveWorkload(spec: Pick<ViewSpec, "workload">, props: P[]): Workload {
  const w = spec.workload;
  const pick = (id: string | undefined, ok: (p: P) => boolean) => props.find((p) => p.id === id && ok(p));
  const isPerson = (p: P) => PERSON.has(p.type);
  const isDate = (p: P) => kindOf({ type: p.type, config: p.config ?? {} }) === "date";
  const isOpen = (p: P) => p.type === "status" || p.type === "checkbox";
  return {
    person: pick(w?.personPropId, isPerson) ?? props.find((p) => p.type === "person") ?? props.find(isPerson),
    date: pick(w?.datePropId, isDate) ?? props.find((p) => p.type === "date" && /due|deadline/i.test(p.name)) ?? props.find((p) => p.type === "date") ?? props.find(isDate),
    effort: pick(w?.effortPropId, isEffortProp),
    open: w?.openPropId === null ? undefined : (pick(w?.openPropId, isOpen) ?? props.find((p) => p.type === "status")),
    unit: w?.unit ?? "day",
    weeks: w?.weeks ?? 2,
    capacity: w?.capacity ?? {},
    weekCapacity: w?.weekCapacity ?? {},
    weekends: w?.weekends ?? true,
  };
}

/**
 * A calendar, timeline or workload view's spec with the date columns it shows now written in, where it only had
 * defaults. Defaults pick by position and name, so without this a column added later (say "Start date") would
 * take over a view that never chose one. Other view types, and choices already saved, come back unchanged.
 */
export function pinViewDates(spec: ViewSpec, props: P[]): ViewSpec {
  const dates = props.filter((p) => p.type === "date" || p.type === "created_time" || p.type === "edited_time");
  const has = (id: string | undefined) => Boolean(id && dates.some((p) => p.id === id));
  if (spec.type === "calendar" && !has(spec.calendar?.datePropId)) {
    const d = dates.find((p) => p.type === "date") ?? dates[0];
    if (d) return { ...spec, calendar: { weekends: true, start: "monday", ...spec.calendar, datePropId: d.id } };
  }
  if (spec.type === "timeline" && !has(spec.timeline?.startPropId)) {
    const { start, end } = timelineProps(spec.timeline, dates);
    if (start) return { ...spec, timeline: { zoom: "month", showTable: true, ...spec.timeline, startPropId: start.id, ...(end ? { endPropId: end.id } : {}) } };
  }
  if (spec.type === "workload" && !props.some((p) => p.id === spec.workload?.datePropId)) {
    const d = resolveWorkload(spec, props).date;
    if (d) return { ...spec, workload: { unit: "day", weeks: 2, capacity: {}, ...spec.workload, datePropId: d.id } };
  }
  return spec;
}

/** Columns from `start`: days for `weeks` × 7 days (weekdays only without weekends), or `weeks` Monday-started weeks. */
export function workloadColumns(start: string, unit: WorkloadUnit, weeks: number, weekends = true): Column[] {
  if (unit === "day")
    return Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i))
      .filter((d) => weekends || !isWeekend(d))
      .map((d) => ({ key: d, start: d, end: d }));
  const monday = weekStartDay(start, "monday");
  return Array.from({ length: weeks }, (_, i) => addDays(monday, i * 7)).map((d) => ({ key: d, start: d, end: addDays(d, 6) }));
}

/** A row is open unless its status is in the Complete group or its done checkbox is ticked. */
export function isOpen(row: R, open: P | undefined): boolean {
  if (!open) return true;
  const v = row.props[open.id];
  if (open.type === "checkbox") return v !== true;
  return open.options.find((o) => o.id === v)?.group !== "complete";
}

/** Effort in hours: a number is hours, a duration is minutes. */
export function effortOf(row: R, effort: P | undefined): number {
  if (!effort) return 0;
  const v = effort.type === "formula" || effort.type === "rollup" ? row.computed?.[effort.id] : row.props[effort.id];
  if (typeof v !== "number" || !Number.isFinite(v)) return 0;
  return effort.type === "duration" ? v / 60 : v;
}

function peopleOf(row: R, p: P): string[] {
  const v = p.type === "created_by" ? row.meta?.createdBy : p.type === "edited_by" ? row.meta?.editedBy : row.props[p.id];
  const ids = (Array.isArray(v) ? v : [v]).map((x) => (typeof x === "string" ? x : (x as { id?: string } | null)?.id)).filter((x): x is string => Boolean(x));
  return ids.length ? [...new Set(ids)] : [UNASSIGNED];
}

/** A person's capacity for one column: per day (default 8 h or 5 items); a week is their override or 5 working days. */
export function capacityFor(w: Pick<Workload, "capacity" | "effort"> & { weekCapacity?: Record<string, number> }, person: string, unit: WorkloadUnit): number {
  const day = w.capacity[person] ?? (w.effort ? DEFAULT_HOURS : DEFAULT_ITEMS);
  return unit === "week" ? (w.weekCapacity?.[person] ?? day * WEEK_DAYS) : day;
}

/**
 * Buckets open rows by person and column. A row with several people counts in full for each. Count mode counts
 * distinct rows per cell; effort mode sums each row's effort share (effort ÷ days in its range) on the cell's days.
 */
export function bucketWorkload<T extends R>(rows: T[], w: Workload, cols: Column[], tz = "Asia/Kolkata"): Lane<T>[] {
  if (!w.person || !w.date || !cols.length) return [];
  const first = cols[0].start, last = cols.at(-1)!.end;
  const colOf = (d: string) => (w.unit === "day" ? d : weekStartDay(d, "monday"));
  const lanes = new Map<string, Lane<T>>();
  const lane = (key: string) => {
    let l = lanes.get(key);
    if (!l) {
      const cap = capacityFor(w, key, w.unit);
      l = { key, total: 0, cells: Object.fromEntries(cols.map((c) => [c.key, { rows: [], load: 0, capacity: cap, over: false }])) };
      lanes.set(key, l);
    }
    return l;
  };
  for (const row of rows) {
    if (!isOpen(row, w.open)) continue;
    const people = peopleOf(row, w.person);
    for (const k of people) lane(k); // people with open work show even when it's outside the window
    const span = rowDateSpan(row, w.date, tz);
    if (!span || span.end < first || span.start > last) continue;
    // Without weekends, work sits on the range's working days; a range that is all weekend keeps its own days.
    let days = daysBetween(span.start, span.end) + 1;
    let skip = (_d: string) => false;
    if (!w.weekends) {
      const working = Array.from({ length: days }, (_, i) => addDays(span.start, i)).filter((d) => !isWeekend(d)).length;
      if (working) [days, skip] = [working, isWeekend];
    }
    const share = effortOf(row, w.effort) / days;
    for (let d = span.start < first ? first : span.start; d <= span.end && d <= last; d = addDays(d, 1)) {
      if (skip(d)) continue;
      for (const k of people) {
        const cell = lane(k).cells[colOf(d)];
        if (!cell) continue;
        if (!cell.rows.includes(row)) {
          cell.rows.push(row);
          if (!w.effort) cell.load += 1;
        }
        if (w.effort) cell.load += share;
      }
    }
  }
  for (const l of lanes.values()) {
    for (const c of Object.values(l.cells)) {
      c.load = Math.round(c.load * 100) / 100;
      c.over = l.key !== UNASSIGNED && c.load > c.capacity;
      l.total += c.load;
    }
    l.total = Math.round(l.total * 100) / 100;
  }
  return [...lanes.values()];
}
