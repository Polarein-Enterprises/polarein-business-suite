/*
 * 7.2 table templates: the built-in ones offered under "Table ▸", and the shape a saved template
 * (db_templates.definition) uses. Pure data plus instantiate(), which gives a definition fresh ids.
 * Templates make the columns (and views) only; no example rows, no fake data.
 *
 * Definition v2 (workspace-plan §3.1, package 1D): props carry `config` and `description`, a template can
 * bring saved `views` and start `restricted` (only the creator and teamspace owners can open it), and a
 * `note` shown above the table. A formula may carry only its `text`: createDatabase compiles it against the
 * new columns. Older definitions (props with options only) still load unchanged.
 */
import type { OptionColor, PropConfig, PropOption, PropType } from "./props/types";
import type { ViewSpec } from "./views/spec";
import { SALARY_TEMPLATE } from "./templates/salary";
import { CATEGORIES, CLASSIC, LIBRARY, type TemplateCategory } from "./templates/library";
import { uuid } from "./uuid";

export { CATEGORIES, type TemplateCategory };

/** A formula in a template may be just its text; the rest is filled in when the table is made. */
export type DefConfig = Omit<PropConfig, "formula"> & { formula?: Partial<NonNullable<PropConfig["formula"]>> & { text: string } };
export type DefProp = { id: string; name: string; type: PropType; options?: PropOption[]; config?: DefConfig; description?: string | null; /** 7.6 AC-25: the new table's column is hidden from the same people. */ hiddenFrom?: ("guest" | "member")[] };
/** `files`: ids of the uploaded files this row held when the template was saved; a new row gets its own rows for them. */
export type DefRow = { title: string; props: Record<string, unknown>; files?: string[] };
/** A saved view: a partial ViewSpec (missing fields take defaultSpec's values), property ids as in `props`. */
export type DefView = { name: string; spec: Partial<ViewSpec> };
export type Definition = { icon: string | null; props: DefProp[]; rows?: DefRow[]; views?: DefView[]; restricted?: boolean; note?: string };
export type BuiltinTemplate = { key: string; name: string; description: string; definition: Definition; /** The picker's filter chip; none for Blank and Salary. */ category?: TemplateCategory };

const opts = (...list: [string, OptionColor][]): PropOption[] => list.map(([name, color]) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, color }));
const STATUS = opts(["Not started", "gray"], ["In progress", "blue"], ["Done", "green"]);
const p = (id: string, name: string, type: PropType, options?: PropOption[]): DefProp => (options ? { id, name, type, options } : { id, name, type });
const title = p("title", "Name", "title");

const CORE: BuiltinTemplate[] = [
  { key: "blank", name: "Blank", description: "An empty table with a Name column", definition: { icon: null, props: [title] } },
  {
    key: "tasks",
    name: "Tasks",
    description: "Status, assignee, due date and priority",
    definition: {
      icon: "✅",
      props: [title, p("status", "Status", "status", STATUS), p("assignee", "Assignee", "person"), p("due", "Due date", "date"), p("priority", "Priority", "select", opts(["Low", "gray"], ["Medium", "amber"], ["High", "red"]))],
    },
  },
  {
    key: "projects",
    name: "Projects",
    description: "Status, owner, dates and progress",
    definition: {
      icon: "🚀",
      props: [title, p("status", "Status", "status", opts(["Planning", "gray"], ["In progress", "blue"], ["On hold", "amber"], ["Done", "green"])), p("owner", "Owner", "person"), p("start", "Start", "date"), p("end", "End", "date"), p("progress", "Progress", "number")],
    },
  },
  {
    key: "meetings",
    name: "Meeting notes",
    description: "Date, attendees and type of meeting",
    definition: {
      icon: "🗓️",
      props: [title, p("date", "Date", "date"), p("attendees", "Attendees", "person"), p("type", "Type", "select", opts(["Standup", "gray"], ["Planning", "blue"], ["Review", "teal"], ["Client", "pink"], ["1:1", "olive"]))],
    },
  },
  {
    key: "crm",
    name: "Clients / CRM",
    description: "Stage, contact, value and next step",
    definition: {
      icon: "🤝",
      props: [
        title,
        p("stage", "Stage", "select", opts(["Lead", "gray"], ["Contacted", "blue"], ["Proposal", "amber"], ["Won", "green"], ["Lost", "red"])),
        p("contact", "Contact", "text"),
        p("email", "Email", "url"),
        p("value", "Value", "number"),
        p("next", "Next step", "date"),
      ],
    },
  },
  {
    key: "bugs",
    name: "Bugs",
    description: "Status, severity, assignee and reported date",
    definition: {
      icon: "🧪",
      props: [title, p("status", "Status", "status", opts(["Open", "gray"], ["In progress", "blue"], ["Fixed", "green"], ["Won't fix", "purple"])), p("severity", "Severity", "select", opts(["Low", "gray"], ["Medium", "amber"], ["High", "red"], ["Critical", "pink"])), p("assignee", "Assignee", "person"), p("reported", "Reported", "date")],
    },
  },
  {
    key: "content",
    name: "Content calendar",
    description: "Status, channels, publish date and owner",
    definition: {
      icon: "📣",
      props: [title, p("status", "Status", "status", opts(["Idea", "gray"], ["Drafting", "blue"], ["Scheduled", "amber"], ["Published", "green"])), p("channel", "Channel", "multi_select", opts(["Blog", "blue"], ["LinkedIn", "teal"], ["Newsletter", "olive"], ["X", "gray"])), p("publish", "Publish date", "date"), p("owner", "Owner", "person")],
    },
  },
  {
    key: "wiki",
    name: "Docs / Wiki",
    description: "Category, owner and last reviewed date",
    definition: {
      icon: "📁",
      props: [title, p("category", "Category", "select", opts(["Guide", "blue"], ["Policy", "amber"], ["Reference", "teal"], ["How-to", "olive"])), p("owner", "Owner", "person"), p("reviewed", "Last reviewed", "date")],
    },
  },
];

/** Blank first, then each category's templates (the originals before the library ones), Salary last: the one list every "new table" flow offers. */
export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  CORE[0],
  ...CATEGORIES.flatMap((category) => [
    ...CORE.slice(1).flatMap((t) => (CLASSIC[t.key]?.category === category ? [{ ...t, category, definition: { ...t.definition, views: CLASSIC[t.key].views } }] : [])),
    ...LIBRARY.filter((t) => t.category === category),
  ]),
  SALARY_TEMPLATE,
];

/**
 * Moves every property id a view spec refers to onto new ids (filter, sorts, groups, columns, calcs, colour
 * rules, card, calendar, timeline, chart). Ids with no mapping are kept; readViewSpec drops them on read.
 */
export function remapViewSpec<S extends Partial<ViewSpec>>(spec: S, ids: Map<string, string>): S {
  const m = (id: string) => ids.get(id) ?? id;
  const mo = (id: string | undefined) => (id === undefined ? undefined : m(id));
  const filter = (g: unknown): unknown => {
    const x = g as { op?: string; children?: unknown[]; propId?: string } | null;
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x.children)) return { ...x, children: x.children.map(filter) };
    return typeof x.propId === "string" ? { ...x, propId: m(x.propId) } : x;
  };
  const s = { ...spec } as Partial<ViewSpec>;
  if (s.filter) s.filter = filter(s.filter) as ViewSpec["filter"];
  if (s.sorts) s.sorts = s.sorts.map((x) => ({ ...x, propId: m(x.propId) }));
  if (s.group) s.group = { ...s.group, propId: m(s.group.propId) };
  if (s.subGroup) s.subGroup = { ...s.subGroup, propId: m(s.subGroup.propId) };
  if (s.props) s.props = s.props.map((x) => ({ ...x, id: m(x.id) }));
  if (s.calcs) s.calcs = Object.fromEntries(Object.entries(s.calcs).map(([k, v]) => [m(k), v]));
  if (s.colorRules) s.colorRules = s.colorRules.map((r) => ({ ...r, filter: filter(r.filter) as ViewSpec["filter"], target: r.target === "row" ? "row" : m(r.target) }));
  if (s.card) s.card = { ...s.card, filesPropId: mo(s.card.filesPropId) };
  if (s.columnTotal) s.columnTotal = { ...s.columnTotal, propId: m(s.columnTotal.propId) };
  if (s.calendar) s.calendar = { ...s.calendar, datePropId: m(s.calendar.datePropId) };
  if (s.timeline) s.timeline = { ...s.timeline, startPropId: m(s.timeline.startPropId), endPropId: mo(s.timeline.endPropId), depPropId: mo(s.timeline.depPropId) };
  if (s.chart) s.chart = { ...s.chart, x: s.chart.x && { ...s.chart.x, propId: m(s.chart.x.propId) }, y: { ...s.chart.y, propId: mo(s.chart.y.propId) }, split: mo(s.chart.split) };
  return s as S;
}

const ID_KEYS = new Set(["id", "propId", "rel", "relationPropId", "targetPropId", "pairedPropId"]);

/**
 * Moves property ids inside a column's config: a formula's AST (prop nodes keep `id`, and `rel` for a relation)
 * and deps, a rollup's relation, target and filter. Only strings under those keys move, never `text` or formats.
 * Decision: not the registry's remapIds, which replaces every string equal to an old id; built-in templates use
 * short ids ("month"), which would also hit values such as a date format of "month".
 */
export function remapConfig<C extends DefConfig | PropConfig>(config: C | undefined, ids: Map<string, string>): C {
  const walk = (v: unknown, key = ""): unknown => {
    if (Array.isArray(v)) return v.map((x) => (key === "deps" && typeof x === "string" ? (ids.get(x) ?? x) : walk(x)));
    if (!v || typeof v !== "object") return ID_KEYS.has(key) && typeof v === "string" ? (ids.get(v) ?? v) : v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "text" ? x : walk(x, k)]));
  };
  return (config ? walk(config) : {}) as C;
}

export type Instantiated = { icon: string | null; props: (DefProp & { options: PropOption[]; config: DefConfig; description: string | null })[]; rows: DefRow[]; views: DefView[]; restricted: boolean; note: string | null };

/**
 * Gives every column a fresh id and moves row values, formula/rollup configs and views onto the new ids.
 * Option ids stay as they are: they only need to be unique within their column. Values for columns that no
 * longer exist are dropped.
 */
export function instantiate(def: Definition, newId: () => string = () => uuid()): Instantiated {
  const ids = new Map(def.props.map((p) => [p.id, newId()]));
  return {
    icon: def.icon,
    props: def.props.map((p) => ({ ...p, id: ids.get(p.id)!, options: p.options ?? [], config: remapConfig(p.config, ids), description: p.description ?? null })),
    rows: (def.rows ?? []).map((r) => ({
      ...(r.files ? { files: r.files } : {}),
      title: r.title,
      props: Object.fromEntries(Object.entries(r.props).flatMap(([k, v]) => (ids.has(k) ? [[ids.get(k)!, v]] : []))),
    })),
    views: (def.views ?? []).map((v) => ({ name: v.name, spec: remapViewSpec(v.spec, ids) })),
    restricted: def.restricted === true,
    note: def.note ?? null,
  };
}
