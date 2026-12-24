/*
 * 7.2 applyView (workspace-plan §3.4): filter (nested and/or), search, sort (several), group and sub-group
 * (with date and number buckets) and per-column calculations. Pure, shared by the server (queryView), CSV
 * export, components and tests. Dates are compared as "YYYY-MM-DD" in the workspace time zone.
 */
import type { CalcFn, Prop, Row } from "@/lib/props/types";
import { groupOf, STATUS_GROUPS } from "@/lib/props/registry";
import { currencyConfig, isMore, moreValue, sumByCurrency } from "@/lib/props/more";
import { isGroup, kindOf, MANY_OPS, NO_VALUE, type Bucket, type Condition, type FilterGroup, type GroupBy, type Kind, type RelativeDate, type ViewSpec, MAX_DAYS } from "./spec";

export type ViewCtx = {
  /** Viewer id, for "me". */
  me: string;
  /** Optional client/company mapping (AC-10/AC-23), for "my company" filters. */
  myCompany?: string | null;
  /** Current database id, for resolving self-relations on sub-items. */
  databaseId?: string;
  timeZone: string;
  weekStart: "monday" | "sunday";
  now: Date;
  /** id → name, for person labels, sorting and search. */
  people?: Map<string, string>;
  /** rowId → title, for relation labels, sorting and search. */
  rowTitles?: Map<string, string>;
};
export type CalcValue = number | string | null;
export type ViewGroup = { key: string; label: string; count: number; calcs: Record<string, CalcValue>; rows: Row[]; sub?: ViewGroup[]; /** TB-8 board column total. */ total?: CalcValue };
export type ViewResult = { total: number; calcs: Record<string, CalcValue>; groups: ViewGroup[] };

/** Key of the single group when a view isn't grouped, and of the "No value" group. */
export const ALL = "*";
export const EMPTY = "";

type P = Pick<Prop, "id" | "name" | "type" | "options"> & { config?: Prop["config"] };
type R = Pick<Row, "id" | "title" | "props"> & { computed?: Row["computed"] | null; meta?: Partial<Row["meta"]> | null };

/* ---------- dates ---------- */

const DAY = 86_400_000;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) => ymd(ms(d) + n * DAY);
const fmtCache = new Map<string, Intl.DateTimeFormat>();
/** The calendar date of an instant in a time zone. */
export function dateIn(t: Date | string, timeZone: string): string {
  let f = fmtCache.get(timeZone);
  if (!f) fmtCache.set(timeZone, (f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })));
  return f.format(typeof t === "string" ? new Date(t) : t);
}
const weekStartOf = (d: string, start: ViewCtx["weekStart"]) => {
  const dow = new Date(ms(d)).getUTCDay(); // 0 Sunday
  return addDays(d, -(start === "monday" ? (dow + 6) % 7 : dow));
};
const monthStart = (d: string, delta = 0) => {
  const x = new Date(ms(d));
  return ymd(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + delta, 1));
};

/** The inclusive date range a relative token covers, in the context's time zone. */
export function relativeRange(rel: RelativeDate, ctx: ViewCtx, days = 7): [string, string] {
  const n = Math.min(MAX_DAYS, Math.max(1, Math.trunc(days) || 7)); // stored before this was checked
  const today = dateIn(ctx.now, ctx.timeZone);
  const week = weekStartOf(today, ctx.weekStart);
  switch (rel) {
    case "today": return [today, today];
    case "tomorrow": return [addDays(today, 1), addDays(today, 1)];
    case "yesterday": return [addDays(today, -1), addDays(today, -1)];
    case "this_week": return [week, addDays(week, 6)];
    case "last_week": return [addDays(week, -7), addDays(week, -1)];
    case "next_week": return [addDays(week, 7), addDays(week, 13)];
    case "this_month": return [monthStart(today), addDays(monthStart(today, 1), -1)];
    case "last_month": return [monthStart(today, -1), addDays(monthStart(today), -1)];
    case "next_month": return [monthStart(today, 1), addDays(monthStart(today, 2), -1)];
    case "this_year": return [`${today.slice(0, 4)}-01-01`, `${today.slice(0, 4)}-12-31`];
    case "past_days": return [addDays(today, 1 - n), today]; // TB-4 logic 3: "Past 7 days" is today and the 6 before
    case "next_days": return [today, addDays(today, n - 1)];
    case "days_ago": return [addDays(today, -n), addDays(today, -n)]; // exactly that one day
    case "days_from_now": return [addDays(today, n), addDays(today, n)];
  }
}

/** A filter's date value (a date, or {relative, n}) as an inclusive range; null when it isn't one. */
function dateRange(v: unknown, ctx: ViewCtx): [string, string] | null {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return [v.slice(0, 10), v.slice(0, 10)];
  const rel = (v as { relative?: RelativeDate; n?: number } | null)?.relative;
  return rel ? relativeRange(rel, ctx, (v as { n?: number }).n ?? 7) : null;
}

/* ---------- reading a cell ---------- */

function raw(row: R, p: P): unknown {
  switch (p.type) {
    case "title": return row.title || null;
    case "created_time": return row.meta?.createdAt ?? null;
    case "created_by": return row.meta?.createdBy ?? null;
    case "edited_time": return row.meta?.editedAt ?? null;
    case "edited_by": return row.meta?.editedBy ?? null;
    case "unique_id": return row.meta?.number ?? null;
    case "formula": case "rollup": return row.computed?.[p.id] ?? null;
    default: return isMore(p.type) ? moreValue(row, p) : (row.props[p.id] ?? null);
  }
}

/** A cell normalised for its kind: string, number, string[], "YYYY-MM-DD", boolean or null. */
function valueOf(row: R, p: P, kind: Kind, tz: string): unknown {
  const v = raw(row, p);
  if (v === null || v === undefined || (typeof v === "object" && v !== null && "error" in v)) return null;
  switch (kind) {
    case "text":
      return typeof v === "string" ? v || null : typeof v === "object" && v && "text" in v ? String((v as { text: unknown }).text) || null : String(v);
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    case "select": case "status":
      return typeof v === "string" ? v : null;
    case "list": {
      const a = (Array.isArray(v) ? v : [v]).map((x) => (typeof x === "string" ? x : (x as { id?: string; name?: string })?.id ?? (x as { name?: string })?.name)).filter((x): x is string => typeof x === "string");
      return a.length ? a : null;
    }
    case "date": {
      const s = typeof v === "string" ? v : typeof v === "object" && v && "start" in v ? (v as { start: unknown }).start : null;
      if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
      return /[zZ]|[+-]\d{2}:?\d{2}$/.test(s.slice(10)) ? dateIn(s, tz) : s.slice(0, 10);
    }
    case "checkbox":
      return v === true;
    default:
      return v;
  }
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || v === false || (Array.isArray(v) && !v.length);

/** Display text of a normalised value: option and person names, for search, "contains" and labels. */
function textOf(p: P, kind: Kind, v: unknown, ctx: ViewCtx): string {
  if (isEmpty(v)) return "";
  const opt = (id: string) => p.options.find((o) => o.id === id)?.name ?? "";
  if (kind === "select" || kind === "status") return opt(v as string);
  if (kind === "list") return (v as string[]).map((id) => (p.type === "multi_select" ? opt(id) : p.type === "relation" ? (ctx.rowTitles?.get(id) ?? id) : (ctx.people?.get(id) ?? id))).join(", ");
  if (kind === "checkbox") return "Yes";
  return String(v);
}

/* ---------- filter ---------- */

/** The ids of an any_of / none_of / all_of value, "me" resolved; null when it isn't a filled list of ids (the condition then doesn't filter). */
export function manyIds(v: unknown, me: string): string[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const ids = v.map((x) => ((x as { token?: unknown } | null)?.token === "me" ? me : x));
  return ids.every((x) => typeof x === "string" && x !== "") ? (ids as string[]) : null;
}

type Compiled = (row: R) => boolean;

function compileCondition(c: Condition, byId: Map<string, P>, ctx: ViewCtx): Compiled | null {
  const p = byId.get(c.propId);
  if (!p) return null;
  const kind = kindOf({ type: p.type, config: p.config ?? {} });
  const tz = ctx.timeZone;
  const get = (r: R) => valueOf(r, p, kind, tz);
  if (c.op === "empty") return (r) => isEmpty(get(r));
  if (c.op === "not_empty") return (r) => !isEmpty(get(r));
  if (c.op === "checked") return (r) => get(r) === true;
  if (c.op === "unchecked") return (r) => get(r) !== true;
  if (MANY_OPS.includes(c.op)) {
    const ids = manyIds(c.value, ctx.me);
    if (!ids) return null; // incomplete: doesn't filter
    const set = new Set(ids);
    if (kind === "select" || kind === "status") {
      if (c.op === "any_of") return (r) => set.has(get(r) as string);
      if (c.op === "none_of") return (r) => !set.has(get(r) as string); // an empty cell matches, as "is not"
    }
    if (kind === "list") {
      const cell = (r: R) => (get(r) as string[] | null) ?? [];
      if (c.op === "any_of") return (r) => cell(r).some((x) => set.has(x));
      if (c.op === "all_of") return (r) => ids.every((x) => cell(r).includes(x));
    }
    return null;
  }
  let val = c.value;
  if ((val as { token?: string } | null)?.token === "me") val = ctx.me;
  if ((val as { token?: string } | null)?.token === "my_company") {
    if (!ctx.myCompany) return () => false; // AC-10 fail closed when caller has no company mapped
    val = ctx.myCompany;
  }
  if (!NO_VALUE.includes(c.op) && (val === undefined || val === null || val === "")) return null; // incomplete: doesn't filter

  if (kind === "text") {
    const q = String(val).toLowerCase();
    const s = (r: R) => String(get(r) ?? "").toLowerCase();
    switch (c.op) {
      case "is": return (r) => s(r) === q;
      case "is_not": return (r) => s(r) !== q;
      case "contains": return (r) => s(r).includes(q);
      case "not_contains": return (r) => !s(r).includes(q);
      case "starts_with": return (r) => s(r).startsWith(q);
      case "ends_with": return (r) => s(r).endsWith(q);
    }
  }
  if (kind === "number") {
    const n = Number(val);
    if (!Number.isFinite(n)) return null;
    const x = (r: R) => get(r) as number | null;
    switch (c.op) {
      case "eq": return (r) => x(r) === n;
      case "neq": return (r) => x(r) !== n;
      case "gt": return (r) => x(r) !== null && x(r)! > n;
      case "lt": return (r) => x(r) !== null && x(r)! < n;
      case "gte": return (r) => x(r) !== null && x(r)! >= n;
      case "lte": return (r) => x(r) !== null && x(r)! <= n;
    }
  }
  if (kind === "select" || kind === "status") {
    if (c.op === "is") return (r) => get(r) === val;
    if (c.op === "is_not") return (r) => get(r) !== val;
    if (c.op === "group_is" || c.op === "group_is_not") {
      const ids = new Set(p.options.filter((o) => o.group === val).map((o) => o.id));
      return c.op === "group_is" ? (r) => ids.has(get(r) as string) : (r) => !ids.has(get(r) as string);
    }
  }
  if (kind === "list") {
    const has = (r: R) => ((get(r) as string[] | null) ?? []).includes(String(val));
    if (c.op === "contains") return has;
    if (c.op === "not_contains") return (r) => !has(r);
  }
  if (kind === "date") {
    const d = (r: R) => get(r) as string | null;
    if (c.op === "between") {
      const [a, b] = Array.isArray(val) ? val.map((x) => dateRange(x, ctx)) : [null, null];
      if (!a || !b) return null;
      return (r) => d(r) !== null && d(r)! >= a[0] && d(r)! <= b[1];
    }
    const rg = dateRange(val, ctx);
    if (!rg) return null;
    const [lo, hi] = rg;
    switch (c.op) {
      case "is": case "relative": return (r) => d(r) !== null && d(r)! >= lo && d(r)! <= hi;
      case "before": return (r) => d(r) !== null && d(r)! < lo;
      case "after": return (r) => d(r) !== null && d(r)! > hi;
      case "on_or_before": return (r) => d(r) !== null && d(r)! <= hi;
      case "on_or_after": return (r) => d(r) !== null && d(r)! >= lo;
    }
  }
  return null; // operator doesn't apply to this type: ignore it
}

/** A filter tree as one predicate. Conditions on deleted properties, or without a value yet, don't filter. */
export function compileFilter(g: FilterGroup, props: P[], ctx: ViewCtx): Compiled {
  const byId = new Map(props.map((p) => [p.id, p]));
  const build = (g: FilterGroup): Compiled | null => {
    const parts = g.children.map((c) => (isGroup(c) ? build(c) : compileCondition(c, byId, ctx))).filter((f): f is Compiled => Boolean(f));
    if (!parts.length) return null;
    return g.op === "or" ? (r) => parts.some((f) => f(r)) : (r) => parts.every((f) => f(r));
  };
  return build(g) ?? (() => true);
}

/* ---------- sort ---------- */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function sortKey(p: P, kind: Kind, v: unknown, ctx: ViewCtx): string | number | null {
  if (isEmpty(v) && kind !== "checkbox") return null;
  switch (kind) {
    case "number": return v as number;
    case "checkbox": return v === true ? 1 : 0;
    case "select": case "status": return p.options.findIndex((o) => o.id === v);
    case "date": return v as string;
    default: return textOf(p, kind, v, ctx);
  }
}

export type SortKey = string | number | null;

/** The order the sorts give: each row's key per sort, and how two sets of keys compare (0: a tie). */
export function sortOrder(props: P[], sorts: ViewSpec["sorts"], ctx: ViewCtx) {
  const byId = new Map(props.map((p) => [p.id, p]));
  const active = sorts.map((s) => ({ s, p: byId.get(s.propId) })).filter((x): x is { s: ViewSpec["sorts"][number]; p: P } => Boolean(x.p));
  const keys = (r: R): SortKey[] =>
    active.map(({ p }) => {
      const kind = kindOf({ type: p.type, config: p.config ?? {} });
      return sortKey(p, kind, valueOf(r, p, kind, ctx.timeZone), ctx);
    });
  const compare = (a: SortKey[], b: SortKey[]) => {
    for (let j = 0; j < active.length; j++) {
      const x = a[j], y = b[j];
      if (x === null || y === null) {
        if (x === y) continue;
        return x === null ? 1 : -1;
      }
      const c = typeof x === "number" && typeof y === "number" ? x - y : typeof x === "string" && typeof y === "string" && active[j].p.type !== "date" ? collator.compare(x, y) : x < y ? -1 : x > y ? 1 : 0;
      if (c) return active[j].s.dir === "asc" ? c : -c;
    }
    return 0;
  };
  return { keys, compare, sorted: active.length > 0 };
}

/** Sorts in place order: each sort in turn, empties last, ties keep position order. */
export function sortRows<T extends R>(rows: T[], props: P[], sorts: ViewSpec["sorts"], ctx: ViewCtx): T[] {
  const order = sortOrder(props, sorts, ctx);
  if (!order.sorted) return rows;
  const keyed = rows.map((r, i) => ({ r, i, k: order.keys(r) }));
  keyed.sort((a, b) => order.compare(a.k, b.k) || a.i - b.i);
  return keyed.map((x) => x.r);
}

/* ---------- calculations ---------- */

export function calculate(fn: CalcFn, rows: R[], p: P, ctx: ViewCtx): CalcValue {
  const kind = kindOf({ type: p.type, config: p.config ?? {} });
  const vals = rows.map((r) => valueOf(r, p, kind, ctx.timeZone));
  const n = rows.length;
  const filled = vals.filter((v) => !isEmpty(v));
  const pct = (k: number) => (n ? (k / n) * 100 : 0);
  // A currency column totals per currency ("₹1,200 · $50") when its cells carry their own code.
  if (p.type === "currency" && fn === "sum" && currencyConfig(p.config ?? undefined).perCell) return sumByCurrency(currencyConfig(p.config ?? undefined), rows.map((r) => r.props[p.id]));
  const nums = () => filled.filter((v): v is number => typeof v === "number");
  const dates = () => filled.filter((v): v is string => typeof v === "string").sort();
  switch (fn) {
    case "count_all": return n;
    case "count_values": return kind === "list" ? filled.reduce<number>((s, v) => s + (v as string[]).length, 0) : filled.length;
    case "count_unique": return new Set(filled.flatMap((v) => (Array.isArray(v) ? v : [v]))).size;
    case "count_empty": return n - filled.length;
    case "count_not_empty": return filled.length;
    case "percent_empty": return pct(n - filled.length);
    case "percent_not_empty": return pct(filled.length);
    case "sum": return nums().reduce((s, x) => s + x, 0);
    case "average": { const a = nums(); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
    case "median": {
      const a = nums().sort((x, y) => x - y);
      if (!a.length) return null;
      const m = a.length >> 1;
      return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
    }
    case "min": { const a = nums(); return a.length ? a.reduce((x, y) => Math.min(x, y)) : null; }
    case "max": { const a = nums(); return a.length ? a.reduce((x, y) => Math.max(x, y)) : null; }
    case "range": { const a = nums(); return a.length ? a.reduce((x, y) => Math.max(x, y)) - a.reduce((x, y) => Math.min(x, y)) : null; }
    case "earliest": return dates()[0] ?? null;
    case "latest": return dates().at(-1) ?? null;
    case "date_range": { const d = dates(); return d.length ? Math.round((ms(d.at(-1)!) - ms(d[0])) / DAY) : null; }
    case "checked": return vals.filter((v) => v === true).length;
    case "unchecked": return n - vals.filter((v) => v === true).length;
    case "percent_checked": return pct(vals.filter((v) => v === true).length);
    case "percent_unchecked": return pct(n - vals.filter((v) => v === true).length);
    default: return null; // show_original / show_unique are rollup-only
  }
}

function calcsOf(rows: R[], spec: ViewSpec, byId: Map<string, P>, ctx: ViewCtx) {
  const out: Record<string, CalcValue> = {};
  for (const [id, fn] of Object.entries(spec.calcs)) {
    const p = byId.get(id);
    if (p) out[id] = calculate(fn, rows, p, ctx);
  }
  return out;
}

/* ---------- groups ---------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayLabel = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const REL = [
  ["r0:today", "Today"], ["r1:tomorrow", "Tomorrow"], ["r2:yesterday", "Yesterday"], ["r3:next7", "Next 7 days"],
  ["r4:last7", "Last 7 days"], ["r5:next30", "Next 30 days"], ["r6:last30", "Last 30 days"],
] as const;

function dateKey(d: string, bucket: Bucket, ctx: ViewCtx): string {
  switch (bucket) {
    case "day": return d;
    case "week": return weekStartOf(d, ctx.weekStart);
    case "year": return d.slice(0, 4);
    case "quarter": return `${d.slice(0, 4)}-Q${Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1}`;
    case "relative": {
      const today = dateIn(ctx.now, ctx.timeZone);
      const diff = Math.round((ms(d) - ms(today)) / DAY);
      if (diff === 0) return REL[0][0];
      if (diff === 1) return REL[1][0];
      if (diff === -1) return REL[2][0];
      if (diff > 0 && diff <= 7) return REL[3][0];
      if (diff < 0 && diff >= -7) return REL[4][0];
      if (diff > 0 && diff <= 30) return REL[5][0];
      if (diff < 0 && diff >= -30) return REL[6][0];
      return d.slice(0, 7);
    }
    default: return d.slice(0, 7); // month
  }
}

/** Relative keys placed on the calendar so they sort among month keys: last 30 days < … < today < … < next 30 days. */
const REL_OFFSET: Record<string, number> = { "r0:today": 0, "r1:tomorrow": 1, "r2:yesterday": -1, "r3:next7": 2, "r4:last7": -2, "r5:next30": 8, "r6:last30": -8 };
function dateSortable(key: string, ctx: ViewCtx): string {
  return key in REL_OFFSET ? addDays(dateIn(ctx.now, ctx.timeZone), REL_OFFSET[key]) : key;
}

function dateLabel(key: string, bucket: Bucket): string {
  const rel = REL.find(([k]) => k === key);
  if (rel) return rel[1];
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return bucket === "week" ? `Week of ${dayLabel(key)}` : dayLabel(key);
  if (/^\d{4}-\d{2}$/.test(key)) return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
  if (/^\d{4}-Q\d$/.test(key)) return `${key.slice(5)} ${key.slice(0, 4)}`;
  return key;
}

const numFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

/** The group keys a row falls under (several for multi-select and person). */
function keysOf(row: R, p: P, kind: Kind, g: GroupBy, ctx: ViewCtx): string[] {
  const v = valueOf(row, p, kind, ctx.timeZone);
  if (kind === "checkbox") return [v === true ? "true" : "false"];
  if (isEmpty(v)) return [EMPTY];
  if (kind === "list") return [...new Set(v as string[])];
  if (kind === "date") return [dateKey(v as string, g.bucket ?? "relative", ctx)];
  if (kind === "number" && g.bucket && typeof g.bucket === "object") return [String(Math.floor((v as number) / g.bucket.size) * g.bucket.size)];
  return [String(v)];
}

function labelOf(key: string, p: P, kind: Kind, g: GroupBy, ctx: ViewCtx): string {
  if (kind === "checkbox") return key === "true" ? "Checked" : "Unchecked";
  if (key === EMPTY) return `No ${p.name}`;
  if (kind === "select" || kind === "status" || p.type === "multi_select") return p.options.find((o) => o.id === key)?.name ?? "Deleted option";
  if (kind === "list") return p.type === "relation" ? (ctx.rowTitles?.get(key) ?? key) : (ctx.people?.get(key) ?? key);
  if (kind === "date") return dateLabel(key, g.bucket ?? "relative");
  if (kind === "number" && g.bucket && typeof g.bucket === "object") return `${numFmt.format(Number(key))} to ${numFmt.format(Number(key) + g.bucket.size)}`;
  if (kind === "number") return numFmt.format(Number(key));
  return key;
}

function groupRows(rows: R[], g: GroupBy, byId: Map<string, P>, spec: ViewSpec, ctx: ViewCtx, sub: GroupBy | null): ViewGroup[] | null {
  const p = byId.get(g.propId);
  if (!p) return null;
  const kind = kindOf({ type: p.type, config: p.config ?? {} });
  const buckets = new Map<string, R[]>();
  // Option groups and both checkbox groups show even when empty (unless "hide empty groups").
  if (kind === "select" || kind === "status" || p.type === "multi_select") for (const o of p.options) buckets.set(o.id, []);
  if (kind === "checkbox") buckets.set("true", []).set("false", []);
  for (const r of rows) for (const k of keysOf(r, p, kind, g, ctx)) (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(r);

  // Option order as the property editor shows it: status options by group (To-do, In progress, Complete), then position.
  const optIdx = new Map(p.options.map((o, i) => [o.id, (kind === "status" ? STATUS_GROUPS.indexOf(groupOf(p, o)) * 1e6 : 0) + i]));
  const asc = (a: string, b: string) => {
    if (kind === "select" || kind === "status" || p.type === "multi_select") return (optIdx.get(a) ?? 1e9) - (optIdx.get(b) ?? 1e9);
    if (kind === "checkbox") return a === "true" ? -1 : 1;
    if (kind === "number") return Number(a) - Number(b);
    if (kind === "date") {
      const x = dateSortable(a, ctx), y = dateSortable(b, ctx);
      return x < y ? -1 : x > y ? 1 : 0;
    }
    return collator.compare(labelOf(a, p, kind, g, ctx), labelOf(b, p, kind, g, ctx));
  };
  const manual = new Map((g.manual ?? []).map((k, i) => [k, i]));
  const keys = [...buckets.keys()].sort((a, b) => {
    if (a === EMPTY || b === EMPTY) return a === b ? 0 : a === EMPTY ? 1 : -1;
    if (g.order === "manual" && (manual.has(a) || manual.has(b))) return (manual.get(a) ?? 1e9) - (manual.get(b) ?? 1e9);
    return g.order === "desc" ? asc(b, a) : asc(a, b);
  });
  return keys
    .map((key): ViewGroup => {
      const rs = buckets.get(key)!;
      const s = sub ? groupRows(rs, sub, byId, spec, ctx, null) : null;
      const total = spec.type === "board" && spec.columnTotal ? byId.get(spec.columnTotal.propId) : undefined;
      return { key, label: labelOf(key, p, kind, g, ctx), count: rs.length, calcs: calcsOf(rs, spec, byId, ctx), rows: rs as Row[], ...(total ? { total: calculate(spec.columnTotal!.fn, rs, total, ctx) } : {}), ...(s ? { sub: s } : {}) };
    })
    .filter((x) => !g.hideEmpty || x.count > 0);
}

/* ---------- apply ---------- */

/** Rows whose title or any property's text contains `q` (case-insensitive). */
function searchRows<T extends R>(rows: T[], props: P[], q: string, ctx: ViewCtx): T[] {
  const s = q.trim().toLowerCase();
  if (!s) return rows;
  const ps = props.map((p) => ({ p, kind: kindOf({ type: p.type, config: p.config ?? {} }) }));
  return rows.filter((r) => ps.some(({ p, kind }) => textOf(p, kind, valueOf(r, p, kind, ctx.timeZone), ctx).toLowerCase().includes(s)));
}

/**
 * The sub-items "Parent item" column: a one-row self-relation. The explicit marker in its relation config
 * (`parentItem: true`) wins; tables made before the marker fall back to the column's name.
 */
export function parentItemProp<T extends Pick<P, "type" | "name" | "config">>(props: T[], databaseId: string): T | undefined {
  const self = props.filter((p) => p.type === "relation" && p.config?.relation?.databaseId === databaseId && p.config?.relation?.limit === 1);
  return self.find((p) => (p.config?.relation as { parentItem?: boolean } | undefined)?.parentItem === true) ?? self.find((p) => /parent/i.test(p.name));
}

/**
 * The whole view over every row: filter, search, sort, then groups (each holding all its rows) and
 * calculations. Slice with `sliceGroups` before sending to a client.
 */
export function applyView(rows: R[], props: P[], spec: ViewSpec, ctx: ViewCtx, search = spec.search): ViewResult {
  let baseRows = rows;
  if (spec.subItems === "top") {
    const parentProp = ctx.databaseId ? parentItemProp(props, ctx.databaseId) : undefined;
    if (parentProp) {
      const allIds = new Set(rows.map((r) => r.id));
      baseRows = rows.filter((r) => {
        const rv = r.props[parentProp.id];
        const pid = Array.isArray(rv) && rv[0] ? (typeof rv[0] === "string" ? rv[0] : (rv[0] as { id?: string }).id) : null;
        return !pid || pid === r.id || !allIds.has(pid);
      });
    }
  }
  const byId = new Map(props.map((p) => [p.id, p]));
  const pred = compileFilter(spec.filter, props, ctx);
  const filtered = sortRows(searchRows(baseRows.filter(pred), props, search, ctx), props, spec.sorts, ctx);
  const calcs = calcsOf(filtered, spec, byId, ctx);
  const groups = (spec.group && groupRows(filtered, spec.group, byId, spec, ctx, spec.subGroup)) || [
    { key: ALL, label: "", count: filtered.length, calcs, rows: filtered as Row[] },
  ];
  return { total: filtered.length, calcs, groups };
}

/** Path of a group for "Load more": "group" or "group::subgroup". */
export const groupPath = (key: string, sub?: string) => (sub === undefined ? key : `${key}::${sub}`);

/** Group keys collapsed by default: explicit `collapsed`, plus older month buckets when `collapseOlder` is on. */
export function collapsedGroupSet(by: GroupBy | null | undefined, groups: { key: string }[]): Set<string> {
  const collapsed = new Set(by?.collapsed ?? []);
  if (!by?.collapseOlder) return collapsed;
  const opened = new Set(by.opened ?? []);
  const monthKeys = groups.map((g) => g.key).filter((k) => /^\d{4}-\d{2}$/.test(k)).sort();
  const latest = monthKeys[monthKeys.length - 1];
  if (!latest) return collapsed;
  for (const k of monthKeys) if (k < latest && !opened.has(k)) collapsed.add(k);
  return collapsed;
}

/**
 * First `limit` rows of each leaf group (or `shown[path]` where a "Load more" asked for more); collapsed
 * groups send no rows. Counts and calculations still cover every row.
 */
export function sliceGroups(res: ViewResult, spec: ViewSpec, shown: Record<string, number> = {}): ViewResult {
  const collapsed = collapsedGroupSet(spec.group, res.groups);
  const subCollapsed = new Set(spec.subGroup?.collapsed ?? []);
  const cut = (g: ViewGroup, path: string, hidden: boolean): ViewGroup => ({ ...g, rows: hidden ? [] : g.rows.slice(0, shown[path] ?? spec.loadLimit) });
  return {
    ...res,
    groups: res.groups.map((g) =>
      g.sub
        ? { ...g, rows: [], sub: g.sub.map((s) => cut(s, groupPath(g.key, s.key), collapsed.has(g.key) || subCollapsed.has(s.key))) }
        : cut(g, g.key, collapsed.has(g.key)),
    ),
  };
}
