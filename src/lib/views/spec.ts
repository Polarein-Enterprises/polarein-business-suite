/*
 * 7.2 view model (workspace-plan §3.4): what a saved view stores. Pure, shared by server and client.
 * Writes go through validateViewSpec (strict: unknown property ids are refused); reads go through
 * readViewSpec (lenient: bad or stale parts fall back to defaults, the rest is kept).
 */
import { z } from "zod";
import type { CalcFn, OptionColor, Prop, PropType } from "@/lib/props/types";

export type RelativeDate =
  | "today" | "tomorrow" | "yesterday" | "this_week" | "last_week" | "next_week"
  | "this_month" | "last_month" | "next_month" | "this_year" | "past_days" | "next_days" | "days_ago" | "days_from_now";

export type FilterOp =
  | "is" | "is_not" | "any_of" | "none_of" | "all_of" | "contains" | "not_contains" | "starts_with" | "ends_with" | "empty" | "not_empty"
  | "eq" | "neq" | "gt" | "lt" | "gte" | "lte"
  | "group_is" | "group_is_not"
  | "before" | "after" | "on_or_before" | "on_or_after" | "between" | "relative"
  | "checked" | "unchecked";

/** value may be a plain value, {token:"me"}, {relative, n?}, for "between" a [from, to] pair of those, or for any_of / none_of / all_of a list of ids ({token:"me"} among people). */
/** `type`: the column type the condition was saved for (stamped by the server). Where a filter limits access, a different type now means nothing matches. */
export type Condition = { propId: string; op: FilterOp; value?: unknown; type?: string };
export type FilterGroup = { op: "and" | "or"; children: (Condition | FilterGroup)[] };
export type Bucket = "day" | "week" | "month" | "quarter" | "year" | "relative" | { size: number };
export type GroupBy = { propId: string; bucket?: Bucket; hideEmpty: boolean; order: "asc" | "desc" | "manual"; manual?: string[]; collapsed: string[]; collapseOlder?: boolean; opened?: string[]; /** Set by a board that grouped itself; switching to another layout drops it. */ auto?: boolean };
export type ViewType = "table" | "board" | "list" | "gallery" | "calendar" | "timeline" | "chart" | "number" | "workload";
export type ViewSort = { propId: string; dir: "asc" | "desc" };
export type ViewProp = { id: string; visible: boolean; width?: number; wrap?: boolean };
/** A view's property list with `id` hidden (added as hidden when the view hasn't stored it yet). */
export const hideProp = (props: ViewProp[], id: string): ViewProp[] => (props.some((p) => p.id === id) ? props.map((p) => (p.id === id ? { ...p, visible: false } : p)) : [...props, { id, visible: false }]);
export const PERIODS = ["day", "week", "month", "quarter", "year"] as const;

export type ViewSpec = {
  type: ViewType;
  filter: FilterGroup;
  sorts: ViewSort[];
  group: GroupBy | null;
  subGroup: GroupBy | null;
  props: ViewProp[];
  calcs: Record<string, CalcFn>;
  frozen: number;
  wrapAll: boolean;
  lines: "rows" | "grid" | "none";
  rowHeight: "compact" | "default" | "tall";
  loadLimit: 10 | 25 | 50 | 100 | 500;
  openIn: "side" | "center" | "full";
  search: string;
  card?: { preview: "none" | "cover" | "content" | "files"; filesPropId?: string; size: "s" | "m" | "l"; fit: boolean };
  calendar?: { datePropId: string; weekends: boolean; start: "monday" | "sunday" };
  timeline?: { startPropId: string; endPropId?: string; zoom: "day" | "week" | "month" | "quarter" | "year"; showTable: boolean; depPropId?: string };
  chart?: {
    kind: "bar" | "hbar" | "line" | "pie" | "donut" | "number";
    x?: { propId: string; bucket?: GroupBy["bucket"] };
    y: { fn: CalcFn; propId?: string };
    split?: string;
    /** Number view: the figure for this period beside the one before it, by a date column (TB-3). */
    compare?: { propId: string; period: (typeof PERIODS)[number] };
    cumulative: boolean;
    omitZero: boolean;
    height: "s" | "m" | "l" | "xl";
    labels: boolean;
    grid: boolean;
  };
  colorRules: { filter: FilterGroup; color: OptionColor; target: "row" | string }[];
  subItems?: "nested" | "flat" | "top";
  defaultTemplateId?: string | null;
  /** TB-8: the number field each board column totals in its header. */
  columnTotal?: { propId: string; fn: (typeof COLUMN_TOTAL_FNS)[number] };
  /** Table view's title column: which column carries the row Open button (default the first visible), and whether the primary column is pinned first. */
  titleView?: { openPropId?: string | null; pin?: boolean };
  /** 7.2.19 workload: missing or stale property ids fall back to defaults in src/lib/views/workload.ts. capacity is per person per day;
   * weekCapacity overrides a person's week (default 5 × the day); weekends false hides Sat/Sun and keeps work off them. */
  workload?: {
    personPropId?: string;
    datePropId?: string;
    effortPropId?: string;
    openPropId?: string | null;
    unit: "day" | "week";
    weeks: number;
    capacity: Record<string, number>;
    weekends?: boolean;
    weekCapacity?: Record<string, number>;
  };
};

export const COLUMN_TOTAL_FNS = ["sum", "average", "min", "max"] as const;
export const MAX_DEPTH = 3;
export const MAX_CONDITIONS = 50;
export const LOAD_LIMITS = [10, 25, 50, 100, 500] as const;
/** The patch for switching a view's layout: filters, sorts and columns stay; a group the board added by itself goes. */
export const layoutPatch = (s: Pick<ViewSpec, "group">, type: ViewType): Partial<ViewSpec> => (type !== "board" && s.group?.auto ? { type, group: null, subGroup: null } : { type });
export const VIEW_TYPES = ["table", "board", "list", "gallery", "calendar", "timeline", "chart", "number", "workload"] as const;
export const RELATIVE_DATES = ["today", "tomorrow", "yesterday", "this_week", "last_week", "next_week", "this_month", "last_month", "next_month", "this_year", "past_days", "next_days", "days_ago", "days_from_now"] as const;

/** "Past N days", "next N days", "N days ago" and "N days from now": N beyond this throws deep inside date maths. */
export const MAX_DAYS = 365;
const daysOk = (v: unknown) => {
  const n = (v as { relative?: unknown; n?: unknown } | null)?.relative !== undefined ? (v as { n?: unknown }).n : undefined;
  return n === undefined || (Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_DAYS);
};
export const isGroup = (c: Condition | FilterGroup): c is FilterGroup => "children" in c;

export const defaultSpec = (type: ViewType = "table"): ViewSpec => ({
  type,
  filter: { op: "and", children: [] },
  sorts: [],
  group: null,
  subGroup: null,
  props: [],
  calcs: {},
  frozen: 0,
  wrapAll: false,
  lines: "grid",
  rowHeight: "default",
  loadLimit: 50,
  openIn: "side",
  search: "",
  colorRules: [],
});

/* ---------- operators and calculations per property type ---------- */

/** How a property's values behave in filters, sorts, groups and calculations. */
export type Kind = "text" | "number" | "select" | "status" | "list" | "date" | "checkbox" | "none";

const FTYPE_KIND: Record<string, Kind> = { number: "number", text: "text", boolean: "checkbox", date: "date", person: "list", page: "list", list: "list", empty: "none" };

export function kindOf(p: Pick<Prop, "type" | "config">): Kind {
  switch (p.type as PropType) {
    case "title": case "text": case "url": case "email": case "phone": return "text";
    case "number": case "duration": case "unique_id": return "number";
    case "select": return "select";
    case "status": return "status";
    case "multi_select": case "person": case "files": case "relation": case "created_by": case "edited_by": return "list";
    case "date": case "created_time": case "edited_time": return "date";
    case "checkbox": return "checkbox";
    case "rating": case "progress": case "currency": case "status_history": case "vote": return "number";
    case "time": case "place": case "color": case "icon": case "barcode": return "text";
    case "verification": case "approval": case "sla": return "select"; // their states are the column's options (props/more.ts)
    case "formula": return FTYPE_KIND[p.config?.formula?.type ?? "empty"] ?? "none";
    case "rollup": {
      const fn = p.config?.rollup?.fn;
      if (fn === "earliest" || fn === "latest" || ((fn === "min" || fn === "max") && ["date", "created_time", "edited_time"].includes(p.config?.rollup?.targetType ?? ""))) return "date";
      if (fn === "show_original" || fn === "show_unique") return "list";
      return "number";
    }
    default: return "none";
  }
}

export const OPS: Record<Kind, FilterOp[]> = {
  text: ["is", "is_not", "contains", "not_contains", "starts_with", "ends_with", "empty", "not_empty"],
  number: ["eq", "neq", "gt", "lt", "gte", "lte", "empty", "not_empty"],
  select: ["is", "is_not", "any_of", "none_of", "empty", "not_empty"],
  status: ["is", "is_not", "any_of", "none_of", "group_is", "group_is_not", "empty", "not_empty"],
  list: ["contains", "not_contains", "empty", "not_empty"],
  date: ["is", "before", "after", "on_or_before", "on_or_after", "between", "relative", "empty", "not_empty"],
  checkbox: ["checked", "unchecked"],
  none: ["empty", "not_empty"],
};
/** Operators whose value is a list of ids. An empty list is "no value yet". */
export const MANY_OPS: FilterOp[] = ["any_of", "none_of", "all_of"];
const PEOPLE_TYPES = ["person", "created_by", "edited_by"];
/** The one place that says which operators a column has: among lists only options and people take a list of values (relations and files don't). */
export function opsFor(p: Pick<Prop, "type" | "config">): FilterOp[] {
  const extra: FilterOp[] = p.type === "multi_select" ? ["any_of", "all_of"] : PEOPLE_TYPES.includes(p.type) ? ["any_of"] : [];
  return extra.length ? ["contains", "not_contains", ...extra, "empty", "not_empty"] : OPS[kindOf(p)];
}

export const OP_LABEL: Record<FilterOp, string> = {
  is: "is", is_not: "is not", any_of: "is any of", none_of: "is none of", all_of: "contains all of", contains: "contains", not_contains: "does not contain", starts_with: "starts with", ends_with: "ends with",
  empty: "is empty", not_empty: "is not empty",
  eq: "=", neq: "≠", gt: ">", lt: "<", gte: "≥", lte: "≤",
  group_is: "group is", group_is_not: "group is not",
  before: "is before", after: "is after", on_or_before: "is on or before", on_or_after: "is on or after", between: "is between", relative: "is within",
  checked: "is checked", unchecked: "is not checked",
};
/** Operators that take no value. */
export const NO_VALUE: FilterOp[] = ["empty", "not_empty", "checked", "unchecked"];

const BASE_CALCS: CalcFn[] = ["count_all", "count_values", "count_unique", "count_empty", "count_not_empty", "percent_empty", "percent_not_empty"];
export const CALCS: Record<Kind, CalcFn[]> = {
  text: BASE_CALCS,
  number: [...BASE_CALCS, "sum", "average", "median", "min", "max", "range"],
  select: BASE_CALCS,
  status: BASE_CALCS,
  list: BASE_CALCS,
  date: [...BASE_CALCS, "earliest", "latest", "date_range"],
  checkbox: ["count_all", "checked", "unchecked", "percent_checked", "percent_unchecked"],
  none: ["count_all"],
};
export const calcsFor = (p: Pick<Prop, "type" | "config">) => CALCS[kindOf(p)];

const CALC_GROUP = { numbers: ["sum", "average", "median", "min", "max", "range"], dates: ["earliest", "latest", "date_range"], checks: ["checked", "unchecked"], count: ["count_all", "count_values", "count_unique", "count_empty", "count_not_empty"], percent: ["percent_empty", "percent_not_empty", "percent_checked", "percent_unchecked"], show: ["show_original", "show_unique"] } satisfies Record<string, CalcFn[]>;
export type CalcGroup = keyof typeof CALC_GROUP;
/** A list of calculations in the order people look for them: totals, dates and ticks first, then counts, percentages and lists. Empty groups are left out. */
export const calcGroups = (fns: readonly CalcFn[]): { key: CalcGroup; fns: CalcFn[] }[] =>
  (Object.keys(CALC_GROUP) as CalcGroup[]).map((key) => ({ key, fns: (CALC_GROUP[key] as CalcFn[]).filter((f) => fns.includes(f)) })).filter((g) => g.fns.length);
/** Message key of a calculation's name for a column: a formula's yes/no result reads Yes / No, not Checked / Unchecked ("checked_yn"). */
export const calcKey = (fn: CalcFn, p?: Pick<Prop, "type">): string => (p?.type === "formula" && /checked$/.test(fn) ? `${fn}_yn` : fn);

export const CALC_LABEL: Record<CalcFn, string> = {
  count_all: "Count all", count_values: "Count values", count_unique: "Count unique", count_empty: "Count empty", count_not_empty: "Count not empty",
  percent_empty: "Percent empty", percent_not_empty: "Percent not empty",
  sum: "Sum", average: "Average", median: "Median", min: "Min", max: "Max", range: "Range",
  earliest: "Earliest date", latest: "Latest date", date_range: "Date range",
  checked: "Checked", unchecked: "Unchecked", percent_checked: "Percent checked", percent_unchecked: "Percent unchecked",
  show_original: "Show original", show_unique: "Show unique",
};
/** Footer label shown before the value ("Sum 1,240"). */
export const CALC_SHORT: Partial<Record<CalcFn, string>> = {
  count_all: "Count", count_values: "Values", count_unique: "Unique", count_empty: "Empty", count_not_empty: "Not empty",
  percent_empty: "Empty", percent_not_empty: "Not empty", earliest: "Earliest", latest: "Latest", date_range: "Range",
  percent_checked: "Checked", percent_unchecked: "Unchecked",
};

/* ---------- validation ---------- */

const CALC_FNS = Object.keys(CALC_LABEL) as [CalcFn, ...CalcFn[]];
const FILTER_OPS = Object.keys(OP_LABEL) as [FilterOp, ...FilterOp[]];
const COLORS = ["gray", "blue", "pink", "olive", "teal", "green", "amber", "red", "purple", "orange"] as const;
const propId = z.string().min(1).max(64);
const bucket = z.union([z.enum(["day", "week", "month", "quarter", "year", "relative"]), z.object({ size: z.number().positive().max(1e12) })]);

const condition = z.object({ propId, op: z.enum(FILTER_OPS), value: z.unknown().optional(), type: z.string().max(40).optional() });
const filterGroup: z.ZodType<FilterGroup> = z.lazy(() => z.object({ op: z.enum(["and", "or"]), children: z.array(z.union([filterGroup, condition])).max(MAX_CONDITIONS) }));

const groupBy = z.object({
  propId,
  bucket: bucket.optional(),
  hideEmpty: z.boolean().default(false),
  order: z.enum(["asc", "desc", "manual"]).default("asc"),
  manual: z.array(z.string().max(200)).max(500).optional(),
  collapsed: z.array(z.string().max(200)).max(500).default([]),
  collapseOlder: z.boolean().optional(),
  opened: z.array(z.string().max(200)).max(500).optional(),
  auto: z.boolean().optional(),
});

const FIELDS = {
  type: z.enum(VIEW_TYPES),
  filter: filterGroup,
  sorts: z.array(z.object({ propId, dir: z.enum(["asc", "desc"]) })).max(10, "A view can have at most 10 sorts."),
  group: groupBy.nullable(),
  subGroup: groupBy.nullable(),
  props: z.array(z.object({ id: propId, visible: z.boolean(), width: z.number().int().min(40).max(2000).optional(), wrap: z.boolean().optional() })).max(200),
  calcs: z.record(z.string(), z.enum(CALC_FNS)),
  frozen: z.number().int().min(0).max(10),
  wrapAll: z.boolean(),
  lines: z.enum(["rows", "grid", "none"]),
  rowHeight: z.enum(["compact", "default", "tall"]),
  loadLimit: z.union(LOAD_LIMITS.map((n) => z.literal(n)) as [z.ZodLiteral<10>, z.ZodLiteral<25>, z.ZodLiteral<50>, z.ZodLiteral<100>, z.ZodLiteral<500>]),
  openIn: z.enum(["side", "center", "full"]),
  search: z.string().max(200),
  card: z.object({ preview: z.enum(["none", "cover", "content", "files"]), filesPropId: propId.optional(), size: z.enum(["s", "m", "l"]), fit: z.boolean() }).optional(),
  calendar: z.object({ datePropId: propId, weekends: z.boolean(), start: z.enum(["monday", "sunday"]) }).optional(),
  timeline: z
    .object({ startPropId: propId, endPropId: propId.optional(), zoom: z.enum(["day", "week", "month", "quarter", "year"]), showTable: z.boolean(), depPropId: propId.optional() })
    .optional(),
  chart: z
    .object({
      kind: z.enum(["bar", "hbar", "line", "pie", "donut", "number"]),
      x: z.object({ propId, bucket: bucket.optional() }).optional(),
      y: z.object({ fn: z.enum(CALC_FNS), propId: propId.optional() }),
      split: propId.optional(),
      compare: z.object({ propId, period: z.enum(PERIODS) }).optional(),
      cumulative: z.boolean(),
      omitZero: z.boolean(),
      height: z.enum(["s", "m", "l", "xl"]),
      labels: z.boolean(),
      grid: z.boolean(),
    })
    .optional(),
  colorRules: z.array(z.object({ filter: filterGroup, color: z.enum(COLORS), target: z.string().min(1).max(64) })).max(50),
  subItems: z.enum(["nested", "flat", "top"]).optional(),
  defaultTemplateId: z.string().uuid().nullable().optional(),
  columnTotal: z.object({ propId, fn: z.enum(COLUMN_TOTAL_FNS) }).optional(),
  titleView: z.object({ openPropId: propId.nullable().optional(), pin: z.boolean().optional() }).optional(),
  workload: z
    .object({
      personPropId: propId.optional(),
      datePropId: propId.optional(),
      effortPropId: propId.optional(),
      openPropId: propId.nullable().optional(),
      unit: z.enum(["day", "week"]).catch("day"),
      weeks: z.number().int().min(1).max(12).catch(2),
      capacity: z.record(z.string().max(64), z.number().min(0).max(1000)).catch({}),
      weekends: z.boolean().optional().catch(undefined),
      weekCapacity: z.record(z.string().max(64), z.number().min(0).max(7000)).optional().catch(undefined),
    })
    .optional(),
};

/** Shape check for a whole spec (no property ids checked; see validateViewSpec). */
export const viewSpecSchema = z.object(FIELDS);

function depthOf(g: FilterGroup): number {
  return 1 + Math.max(0, ...g.children.map((c) => (isGroup(c) ? depthOf(c) : 0)));
}
function conditionsOf(g: FilterGroup): Condition[] {
  return g.children.flatMap((c) => (isGroup(c) ? conditionsOf(c) : [c]));
}

/** Every property id a spec refers to. */
export function propIdsOf(s: ViewSpec): string[] {
  const ids = [
    ...conditionsOf(s.filter).map((c) => c.propId),
    ...s.sorts.map((x) => x.propId),
    ...(s.group ? [s.group.propId] : []),
    ...(s.subGroup ? [s.subGroup.propId] : []),
    ...s.props.map((p) => p.id),
    ...Object.keys(s.calcs),
    ...s.colorRules.flatMap((r) => [...conditionsOf(r.filter).map((c) => c.propId), ...(r.target === "row" ? [] : [r.target])]),
  ];
  if (s.card?.filesPropId) ids.push(s.card.filesPropId);
  if (s.columnTotal) ids.push(s.columnTotal.propId);
  if (s.calendar) ids.push(s.calendar.datePropId);
  if (s.timeline) ids.push(...[s.timeline.startPropId, s.timeline.endPropId, s.timeline.depPropId].filter((x): x is string => Boolean(x)));
  if (s.chart) ids.push(...[s.chart.x?.propId, s.chart.y.propId, s.chart.split, s.chart.compare?.propId].filter((x): x is string => Boolean(x)));
  return ids;
}

/**
 * Strict check for a write: shape, filter depth ≤ 3, ≤ 50 conditions, and every property id must exist.
 * Throws a ZodError with a plain-English message.
 */
export function validateViewSpec(raw: unknown, props: Pick<Prop, "id">[]): ViewSpec {
  const known = new Set(props.map((p) => p.id));
  return viewSpecSchema
    .superRefine((s, ctx) => {
      if (depthOf(s.filter) > MAX_DEPTH) ctx.addIssue({ code: "custom", message: `Filter groups can nest at most ${MAX_DEPTH} levels deep.` });
      if (conditionsOf(s.filter).length > MAX_CONDITIONS) ctx.addIssue({ code: "custom", message: `A view can have at most ${MAX_CONDITIONS} filter conditions.` });
      if (!conditionsOf(s.filter).flatMap((c) => [c.value].flat()).every(daysOk)) ctx.addIssue({ code: "custom", message: `Past and next days take a whole number from 1 to ${MAX_DAYS}.` });
      const unknown = propIdsOf(s as ViewSpec).find((id) => !known.has(id));
      if (unknown) ctx.addIssue({ code: "custom", message: "This view refers to a property that no longer exists." });
    })
    .parse(raw) as ViewSpec;
}

/** Keeps the parts of a filter tree that are valid and refer to known properties; trims depth and count. */
function cleanFilter(raw: unknown, known: Set<string>, depth = 1, budget = { n: MAX_CONDITIONS }): FilterGroup {
  const g = raw as { op?: unknown; children?: unknown } | null;
  const out: FilterGroup = { op: g?.op === "or" ? "or" : "and", children: [] };
  if (!g || !Array.isArray(g.children)) return out;
  for (const c of g.children) {
    if (c && typeof c === "object" && "children" in c) {
      if (depth < MAX_DEPTH) out.children.push(cleanFilter(c, known, depth + 1, budget));
    } else {
      const r = condition.safeParse(c);
      if (r.success && known.has(r.data.propId) && budget.n-- > 0) out.children.push(r.data);
    }
  }
  return out;
}

/**
 * Lenient read of a stored spec: each field that fails its check falls back to the default, references to
 * deleted properties are dropped, and properties missing from `props` are appended (new columns show up).
 */
export function readViewSpec(raw: unknown, props: Pick<Prop, "id">[]): ViewSpec {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const known = new Set(props.map((p) => p.id));
  const out = defaultSpec();
  for (const key of Object.keys(FIELDS) as (keyof typeof FIELDS)[]) {
    if (r[key] === undefined) continue;
    const p = FIELDS[key].safeParse(r[key]);
    if (p.success) (out as Record<string, unknown>)[key] = p.data;
  }
  out.filter = cleanFilter(r.filter, known);
  out.sorts = out.sorts.filter((s) => known.has(s.propId));
  if (out.group && !known.has(out.group.propId)) out.group = null;
  if (out.subGroup && (!out.group || !known.has(out.subGroup.propId))) out.subGroup = null;
  out.calcs = Object.fromEntries(Object.entries(out.calcs).filter(([id]) => known.has(id)));
  out.colorRules = out.colorRules
    .filter((c) => c.target === "row" || known.has(c.target))
    .map((c) => ({ ...c, filter: cleanFilter(c.filter, known) }));
  const seen = new Set<string>();
  out.props = out.props.filter((p) => known.has(p.id) && !seen.has(p.id) && seen.add(p.id));
  for (const p of props) if (!seen.has(p.id)) out.props.push({ id: p.id, visible: true });
  if (out.card?.filesPropId && !known.has(out.card.filesPropId)) out.card = { ...out.card, filesPropId: undefined };
  if (out.titleView?.openPropId && !known.has(out.titleView.openPropId)) out.titleView = { ...out.titleView, openPropId: null };
  if (out.calendar && !known.has(out.calendar.datePropId)) delete out.calendar;
  if (out.columnTotal && !known.has(out.columnTotal.propId)) delete out.columnTotal;
  if (out.timeline && !known.has(out.timeline.startPropId)) delete out.timeline;
  if (out.chart?.compare && !known.has(out.chart.compare.propId)) out.chart = { ...out.chart, compare: undefined };
  if (out.chart && [out.chart.x?.propId, out.chart.y.propId, out.chart.split].some((id) => id && !known.has(id))) delete out.chart;
  return out;
}

/** Columns in view order: visible ones only. The title column can't be hidden except in a table view. */
export function visibleProps<P extends Pick<Prop, "id" | "type">>(spec: ViewSpec, props: P[]): P[] {
  const byId = new Map(props.map((p) => [p.id, p]));
  const ordered = spec.props.map((v) => ({ v, p: byId.get(v.id) })).filter((x): x is { v: ViewProp; p: P } => Boolean(x.p));
  for (const p of props) if (!spec.props.some((v) => v.id === p.id)) ordered.push({ v: { id: p.id, visible: true }, p });
  return ordered.filter((x) => x.v.visible || (x.p.type === "title" && spec.type !== "table")).map((x) => x.p);
}
