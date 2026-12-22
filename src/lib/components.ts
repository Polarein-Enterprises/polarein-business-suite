/*
 * Page components (docs/components-catalogue.md): the catalogue, each kind's config (kept as a JSON string in
 * the block's `config` prop, so it syncs through Yjs), and the maths the components show. Pure, so it runs on
 * the server and the client and is tested alone (components.test.ts).
 */
import { applyView, FILTER_OPS, hasOptions, textOf, type Filter, type Prop, type Row, type Sort } from "./db-props";
import { formatDuration } from "./number-format";
import { kindOf } from "./views/spec";

/* Catalogue ------------------------------------------------------------------------------------------- */

export const KINDS = ["table", "chart", "kpi", "progress", "mytasks", "agenda", "people", "children", "toc", "button", "form"] as const;
export type Kind = (typeof KINDS)[number];
export const CATEGORIES = ["Data", "Tasks", "People", "Pages", "Actions", "Google", "Coming"] as const;
export type Category = (typeof CATEGORIES)[number];

export type CatalogueItem = { kind: Kind | null; /** a block type other than `component` that the gallery inserts (7.5 Google blocks) */ block?: "drive_folder" | "drive_file"; key: string; name: string; description: string; category: Category; keywords: string; needs?: string };

/** Everything the gallery lists. `kind: null` means it can't be built yet; `needs` says why. */
export const CATALOGUE: CatalogueItem[] = [
  { kind: "table", key: "table", name: "Linked table", description: "A filtered view of a table, rows editable in place", category: "Data", keywords: "linked view database rows list" },
  { kind: "chart", key: "chart", name: "Chart", description: "Bar, line, pie or donut from a table, counted or summed", category: "Data", keywords: "graph bar line donut pie dashboard" },
  { kind: "kpi", key: "kpi", name: "Number", description: "One figure: a count, sum or average with a filter", category: "Data", keywords: "kpi metric stat total count sum average dashboard" },
  { kind: "progress", key: "progress", name: "Progress", description: "A bar from a value, a table's done vs total, or Reckon", category: "Data", keywords: "percent done reckon project completion" },
  { kind: "mytasks", key: "mytasks", name: "My tasks", description: "Open rows assigned to you, across every table", category: "Tasks", keywords: "assigned me todo due" },
  { kind: "agenda", key: "agenda", name: "Agenda", description: "A table's dates for the next days, grouped by day", category: "Tasks", keywords: "calendar upcoming due dates schedule" },
  { kind: "people", key: "people", name: "Team", description: "The people in a teamspace, with their roles", category: "People", keywords: "members people team directory" },
  { kind: "children", key: "children", name: "Subpages", description: "This page's subpages as a list", category: "Pages", keywords: "child pages list index" },
  { kind: "toc", key: "toc", name: "Table of contents", description: "This page's headings, linked", category: "Pages", keywords: "toc outline headings contents" },
  { kind: "button", key: "button", name: "New-row button", description: "Adds a row to a table with preset values", category: "Actions", keywords: "create add row template button" },
  { kind: "form", key: "form", name: "Form", description: "Fields that add a row to a table, with a thank-you", category: "Actions", keywords: "form input submit intake request" },
  { kind: null, block: "drive_folder", key: "drive", name: "Drive folder", description: "A Drive folder listed live", category: "Google", keywords: "google drive folder files" },
  { kind: null, block: "drive_file", key: "gdoc", name: "Google Doc preview", description: "A Doc, Sheet or Slides, live", category: "Google", keywords: "google docs sheets slides" },
  { kind: null, key: "gmail", name: "Gmail thread", description: "An email thread linked to the page", category: "Google", keywords: "email gmail", needs: "Needs Google sign-in; Later in the PRD" },
  { kind: null, key: "meetings", name: "Meeting notes", description: "Recent meetings with summaries", category: "Coming", keywords: "meetings notes transcript", needs: "Needs Meetings (7.3)" },
  { kind: null, key: "approval", name: "Approval", description: "Approve or send back, logged", category: "Coming", keywords: "approve sign-off client review", needs: "Needs client actions (7.6)" },
  { kind: null, key: "timeline", name: "Timeline", description: "Rows on a time axis", category: "Coming", keywords: "gantt timeline roadmap", needs: "Needs timeline view (TB-16)" },
  { kind: null, key: "feed", name: "Activity feed", description: "Alerts and changes as they happen", category: "Coming", keywords: "alerts activity feed log", needs: "Needs alert rules (7.9)" },
];

/* Config ---------------------------------------------------------------------------------------------- */

export type Measure = "count" | "sum" | "avg" | "min" | "max";
export type ChartType = "bar" | "line" | "donut" | "pie";
export type Config = {
  title: string;
  tableId: string | null;
  filters: Filter[];
  sort: Sort | null;
  /** Columns shown (table) or asked for (form). Empty: the table's first few. */
  fields: string[];
  limit: number;
  chart: ChartType;
  groupBy: string | null;
  measure: Measure;
  valueProp: string | null;
  /** progress */
  source: "manual" | "table" | "reckon";
  value: number;
  statusProp: string | null;
  teamspaceId: string | null;
  reckonProject: string;
  /** agenda */
  dateProp: string | null;
  days: number;
  /** button and form: preset cell values; "@me" and "@today" are filled in when the row is made. */
  values: Record<string, unknown>;
  required: string[];
  label: string;
  thanks: string;
  open: boolean;
  /** 4B: linked view id in `database_views` (when migrated from legacy table component). */
  viewId: string | null;
};

export const DEFAULTS: Config = {
  title: "",
  tableId: null,
  filters: [],
  sort: null,
  fields: [],
  limit: 10,
  chart: "bar",
  groupBy: null,
  measure: "count",
  valueProp: null,
  source: "manual",
  value: 0,
  statusProp: null,
  teamspaceId: null,
  reckonProject: "",
  dateProp: null,
  days: 14,
  values: {},
  required: [],
  label: "",
  thanks: "Thanks, it's in.",
  open: false,
  viewId: null,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROP_ID = /^[\w-]{1,64}$/;
const str = (v: unknown, max: number, d: string) => (typeof v === "string" ? v.slice(0, max) : d);
const id = (v: unknown, re = PROP_ID) => (typeof v === "string" && re.test(v) ? v : null);
const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map((x) => id(x)).filter((x): x is string => Boolean(x)))].slice(0, 50) : []);
const int = (v: unknown, min: number, max: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);

/**
 * A block's config from its JSON prop. Anything a co-editor (or an old version) wrote that doesn't fit is
 * replaced by the default, so a component never crashes on its own settings.
 */
export function parseConfig(json: string | null | undefined): Config {
  let raw: Record<string, unknown> = {};
  try {
    const v = JSON.parse(json || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) raw = v;
  } catch {}
  const filters = Array.isArray(raw.filters)
    ? raw.filters
        .filter((f): f is Filter => f && typeof f === "object" && Boolean(id(f.propId)) && (FILTER_OPS as readonly string[]).includes(f.op))
        .map((f) => ({ propId: f.propId, op: f.op, value: str(f.value, 500, "") }))
        .slice(0, 20)
    : [];
  const s = raw.sort as Sort | null | undefined;
  const values: Record<string, unknown> = {};
  if (raw.values && typeof raw.values === "object" && !Array.isArray(raw.values))
    for (const [k, v] of Object.entries(raw.values).slice(0, 50)) if (PROP_ID.test(k) && JSON.stringify(v).length <= 2000) values[k] = v;
  return {
    title: str(raw.title, 200, ""),
    tableId: id(raw.tableId, UUID),
    filters,
    sort: s && typeof s === "object" && id(s.propId) && (s.dir === "asc" || s.dir === "desc") ? { propId: s.propId, dir: s.dir } : null,
    fields: ids(raw.fields),
    limit: int(raw.limit, 1, 200, DEFAULTS.limit),
    chart: oneOf(raw.chart, ["bar", "line", "donut", "pie"], "bar"),
    groupBy: id(raw.groupBy),
    measure: oneOf(raw.measure, ["count", "sum", "avg", "min", "max"], "count"),
    valueProp: id(raw.valueProp),
    source: oneOf(raw.source, ["manual", "table", "reckon"], "manual"),
    value: int(raw.value, 0, 100, 0),
    statusProp: id(raw.statusProp),
    teamspaceId: id(raw.teamspaceId, UUID),
    reckonProject: str(raw.reckonProject, 300, ""),
    dateProp: id(raw.dateProp),
    days: int(raw.days, 1, 365, DEFAULTS.days),
    values,
    required: ids(raw.required),
    label: str(raw.label, 80, ""),
    thanks: str(raw.thanks, 300, DEFAULTS.thanks),
    open: raw.open === true,
    viewId: id(raw.viewId, UUID),
  };
}

/** Only the keys that differ from the defaults, so block props stay small. */
export function stringifyConfig(c: Partial<Config>): string {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(c)) if (JSON.stringify(v) !== JSON.stringify(DEFAULTS[k as keyof Config])) out[k] = v;
  return JSON.stringify(out);
}

/* Filters with "me" and "today" ------------------------------------------------------------------------ */

export const ME = "@me";
export const TODAY = "@today";

/** Today in the viewer's own time zone, "YYYY-MM-DD". */
export const localToday = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Puts the viewer's id and today's date into filter values and preset values. */
export function resolveToken(v: unknown, meId: string, today: string): unknown {
  if (v === ME) return [meId];
  if (v === TODAY) return today;
  return v;
}
export const resolveFilters = (filters: Filter[], meId: string, today: string): Filter[] =>
  filters.map((f) => (f.value === ME ? { ...f, value: meId } : f.value === TODAY ? { ...f, value: today } : f));

export const filterRows = (rows: Row[], props: Prop[], c: Pick<Config, "filters" | "sort">, meId: string, today: string) =>
  applyView(rows, props, { filters: resolveFilters(c.filters, meId, today), sort: c.sort });

/* Aggregation ------------------------------------------------------------------------------------------ */

export type Group = { key: string; label: string; color: string | null; value: number };
type Person = { id: string; name: string };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Columns a sum, average, min or max can read: number, duration, and formulas and rollups with a number result. */
export const isMeasurable = (p: Pick<Prop, "type" | "config">) => ["number", "duration", "formula", "rollup"].includes(p.type) && kindOf({ type: p.type, config: p.config ?? {} }) === "number";

/** A measured figure as shown: durations (stored in minutes) read hh:mm. */
export const formatMeasure = (n: number | null, prop: Pick<Prop, "type"> | undefined, fmt: (n: number | null) => string) =>
  n !== null && prop?.type === "duration" ? formatDuration(n) : fmt(n);

/** Count, sum, average, min or max. Sum etc. read `prop`; rows without a number are left out of those. Null when there's nothing to show. */
export function measure(rows: Row[], m: Measure, prop: Prop | undefined): number | null {
  if (m === "count") return rows.length;
  if (!prop) return null;
  const read = (r: Row) => (prop.type === "formula" || prop.type === "rollup" ? r.computed?.[prop.id] : r.props[prop.id]);
  const xs = rows.map((r) => num(read(r))).filter((x): x is number => x !== null);
  if (!xs.length) return m === "sum" ? 0 : null;
  if (m === "sum") return xs.reduce((a, b) => a + b, 0);
  if (m === "avg") return xs.reduce((a, b) => a + b, 0) / xs.length;
  return m === "min" ? Math.min(...xs) : Math.max(...xs);
}

/** The keys a row falls under for a field: one, or several for multi-select and person. */
function keysOf(row: Row, prop: Prop): string[] {
  const v = prop.type === "title" ? row.title : row.props[prop.id];
  if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) return prop.type === "checkbox" ? ["false"] : [""];
  if (prop.type === "multi_select" || prop.type === "person") return (v as unknown[]).map(String);
  if (prop.type === "checkbox") return [String(v === true)];
  if (prop.type === "date") return [String(v).slice(0, 7)]; // by month
  if (hasOptions(prop.type)) return [String(v)];
  return [textOf(prop, v)];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Rows grouped by a field and measured: option fields keep their option order and colour, dates go by month
 * in time order, everything else by value, largest first. Empty values are one "No value" group, last.
 */
export function groupRows(rows: Row[], props: Prop[], groupBy: string | null, m: Measure, valueProp: string | null, people: Person[] = []): Group[] {
  const g = props.find((p) => p.id === groupBy);
  const vp = props.find((p) => p.id === valueProp);
  if (!g) return [];
  const buckets = new Map<string, Row[]>();
  for (const r of rows) for (const k of keysOf(r, g)) buckets.set(k, [...(buckets.get(k) ?? []), r]);
  const label = (k: string) => {
    if (k === "") return "No value";
    if (hasOptions(g.type)) return g.options.find((o) => o.id === k)?.name ?? "Removed option";
    if (g.type === "person") return people.find((p) => p.id === k)?.name ?? "Former member";
    if (g.type === "checkbox") return k === "true" ? "Checked" : "Unchecked";
    if (g.type === "date") return `${MONTHS[Number(k.slice(5, 7)) - 1] ?? ""} ${k.slice(0, 4)}`;
    return k;
  };
  const out = [...buckets].map(([key, rs]): Group => ({ key, label: label(key), color: hasOptions(g.type) ? (g.options.find((o) => o.id === key)?.color ?? null) : null, value: measure(rs, m, vp) ?? 0 }));
  const empty = out.filter((x) => x.key === "");
  const rest = out.filter((x) => x.key !== "");
  if (hasOptions(g.type)) rest.sort((a, b) => g.options.findIndex((o) => o.id === a.key) - g.options.findIndex((o) => o.id === b.key));
  else if (g.type === "date" || g.type === "checkbox") rest.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  else rest.sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  return [...rest, ...empty];
}

/* Done and progress ------------------------------------------------------------------------------------ */

const DONE = /^(done|complete|completed|closed|resolved|shipped|finished|won|cancell?ed)$/i;

/** Whether a row's status (a status or select option named like Done, or a ticked checkbox) counts as done. */
export function isDone(prop: Prop, v: unknown): boolean {
  if (prop.type === "checkbox") return v === true;
  if (hasOptions(prop.type)) return DONE.test(prop.options.find((o) => o.id === v)?.name.trim() ?? "");
  return false;
}

/** The field that says whether a row is done: the chosen one, else the first status field, else the first checkbox. */
export const statusPropOf = (props: Prop[], chosen?: string | null) =>
  props.find((p) => p.id === chosen && (hasOptions(p.type) || p.type === "checkbox")) ?? props.find((p) => p.type === "status") ?? props.find((p) => p.type === "checkbox");

/** Done vs total, % floored so it never shows 100 before the last row is done. No rows or no status field: null %. */
export function doneProgress(rows: Row[], props: Prop[], chosen?: string | null) {
  const sp = statusPropOf(props, chosen);
  const done = sp ? rows.filter((r) => isDone(sp, r.props[sp.id])).length : 0;
  return { done, total: rows.length, percent: sp && rows.length ? Math.floor((100 * done) / rows.length) : null };
}

/* My tasks --------------------------------------------------------------------------------------------- */

export type TaskTable = { id: string; title: string; props: Prop[]; rows: Row[] };
export type Task = { id: string; title: string; tableId: string; tableTitle: string; due: string | null; status: string; overdue: boolean };

/**
 * Open rows assigned to me: tables with a person field and a status (status, or a checkbox), rows where any
 * person field holds me and the status isn't done. Earliest due first, undated last.
 */
export function myTasks(tables: TaskTable[], meId: string, today: string): Task[] {
  const out: Task[] = [];
  for (const t of tables) {
    const persons = t.props.filter((p) => p.type === "person");
    const sp = statusPropOf(t.props);
    if (!persons.length || !sp) continue;
    const dp = t.props.find((p) => p.type === "date");
    for (const r of t.rows) {
      if (!persons.some((p) => Array.isArray(r.props[p.id]) && (r.props[p.id] as unknown[]).includes(meId))) continue;
      if (isDone(sp, r.props[sp.id])) continue;
      const due = dp && typeof r.props[dp.id] === "string" ? (r.props[dp.id] as string) : null;
      out.push({ id: r.id, title: r.title, tableId: t.id, tableTitle: t.title, due, status: textOf(sp, r.props[sp.id]), overdue: Boolean(due && due < today) });
    }
  }
  return out.sort((a, b) => (a.due && b.due ? a.due.localeCompare(b.due) : a.due ? -1 : b.due ? 1 : 0) || a.title.localeCompare(b.title));
}

/* Agenda ----------------------------------------------------------------------------------------------- */

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Rows dated from today to today + days − 1, grouped by day in date order. */
export function agenda(rows: Row[], dateProp: string | null, days: number, today: string): { day: string; rows: Row[] }[] {
  if (!dateProp) return [];
  const end = addDays(today, days);
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    const d = r.props[dateProp];
    if (typeof d === "string" && d >= today && d < end) by.set(d, [...(by.get(d) ?? []), r]);
  }
  return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([day, rows]) => ({ day, rows }));
}

/* Page helpers ----------------------------------------------------------------------------------------- */

type AnyBlock = { id?: string; type: string; props?: Record<string, unknown>; content?: unknown; children?: AnyBlock[] };

const plain = (content: unknown): string =>
  Array.isArray(content) ? content.map((c) => (typeof c?.text === "string" ? c.text : c?.type === "link" ? plain(c.content) : c?.props?.label ? `@${c.props.label}` : "")).join("") : "";

/** Headings in document order (children included), for the table of contents. */
export function tocOf(blocks: AnyBlock[]): { id: string; level: number; text: string }[] {
  const out: { id: string; level: number; text: string }[] = [];
  const walk = (bs: AnyBlock[]) => {
    for (const b of bs) {
      if (b.type === "heading" && b.id) out.push({ id: b.id, level: Number(b.props?.level) || 1, text: plain(b.content).trim() });
      if (b.children?.length) walk(b.children);
    }
  };
  walk(blocks);
  return out;
}

/** Blocks without ids (recursively), so a saved component gets fresh ones each time it is inserted. */
export function stripIds<T extends AnyBlock>(blocks: T[]): T[] {
  return blocks.map(({ id: _id, children, ...b }) => ({ ...b, children: stripIds(children ?? []) }) as unknown as T);
}

/** A short line describing saved blocks, for /templates and the gallery. */
export function describeBlocks(blocks: AnyBlock[]): string {
  const names = blocks.map((b) => (b.type === "component" ? (CATALOGUE.find((c) => c.kind === b.props?.kind)?.name ?? "Component") : plain(b.content).trim().slice(0, 40) || b.type));
  return names.filter(Boolean).slice(0, 4).join(" · ") + (names.length > 4 ? ` · +${names.length - 4}` : "");
}
