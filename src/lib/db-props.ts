/*
 * 7.2 database properties: types, cell value shapes, coercion when a column changes type, and the
 * sort and filter that the table view applies. Pure, so it runs on the server and the client and is tested alone.
 *
 * Cell values (pages.props[propId]):
 *   text, url        string
 *   number           number
 *   select, status   option id
 *   multi_select     option id[]
 *   person           user id[]
 *   date             "YYYY-MM-DD"
 *   checkbox         boolean
 *   title            never stored here: it is the row page's own title
 */

export const PROP_TYPES = ["title", "text", "number", "select", "multi_select", "status", "person", "date", "checkbox", "url"] as const;
export type PropType = (typeof PROP_TYPES)[number];

export const TYPE_LABEL: Record<PropType, string> = {
  title: "Title",
  text: "Text",
  number: "Number",
  select: "Select",
  multi_select: "Multi-select",
  status: "Status",
  person: "Person",
  date: "Date",
  checkbox: "Checkbox",
  url: "URL",
};

/** Option colours: monochrome plus Reckon's health and series tokens (DESIGN.md), never a fill. */
export const OPTION_COLORS = ["gray", "blue", "pink", "olive", "teal", "green", "amber", "red", "purple"] as const;
export type OptionColor = (typeof OPTION_COLORS)[number];
export const COLOR_VAR: Record<OptionColor, string> = {
  gray: "var(--ink-3)",
  blue: "var(--series-1)",
  pink: "var(--series-2)",
  olive: "var(--series-3)",
  teal: "var(--series-4)",
  green: "var(--health-on-track)",
  amber: "var(--health-at-risk)",
  red: "var(--health-off-track)",
  purple: "var(--health-stale)",
};

export type PropOption = { id: string; name: string; color: OptionColor };
export type Prop = { id: string; name: string; type: PropType; options: PropOption[] };
export type Row = { id: string; title: string; props: Record<string, unknown> };

export const hasOptions = (t: PropType) => t === "select" || t === "multi_select" || t === "status";
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Next colour for a new option: cycles through the palette, skipping gray. */
export const nextColor = (options: PropOption[]): OptionColor => OPTION_COLORS[1 + (options.length % (OPTION_COLORS.length - 1))];

/**
 * Checks a value sent for a cell against its column. Returns the value to store, or null to clear it.
 * Throws on a value that can't belong to the column (trust boundary: called by the server action).
 */
export function cleanValue(prop: Prop, v: unknown): unknown {
  if (v === null || v === undefined || v === "") return null;
  const bad = () => {
    throw new Error(`That isn't a valid ${TYPE_LABEL[prop.type].toLowerCase()} value.`);
  };
  const ids = new Set(prop.options.map((o) => o.id));
  switch (prop.type) {
    case "title":
      return bad();
    case "text":
    case "url":
      return typeof v === "string" && v.length <= 10_000 ? v : bad();
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? v : bad();
    case "select":
    case "status":
      return typeof v === "string" && ids.has(v) ? v : bad();
    case "multi_select": {
      const a = strArr(v);
      if (!Array.isArray(v) || a.length !== v.length || a.some((x) => !ids.has(x))) bad();
      return a.length ? [...new Set(a)] : null;
    }
    case "person": {
      const a = strArr(v);
      if (!Array.isArray(v) || a.length !== v.length || a.length > 100) bad();
      return a.length ? [...new Set(a)] : null;
    }
    case "date":
      return isDate(v) ? v : bad();
    case "checkbox":
      return typeof v === "boolean" ? v || null : bad();
  }
}

/** A cell as plain text: used for "contains" filters, text sort and converting a column to text. */
export function textOf(prop: Prop, v: unknown): string {
  if (v === null || v === undefined) return "";
  const name = (id: unknown) => prop.options.find((o) => o.id === id)?.name ?? "";
  switch (prop.type) {
    case "select":
    case "status":
      return name(v);
    case "multi_select":
      return strArr(v).map(name).filter(Boolean).join(", ");
    case "checkbox":
      return v === true ? "Yes" : "";
    case "person":
      return ""; // names live in users, not here
    default:
      return String(v);
  }
}

/**
 * Converts a column to another type. Returns the new options and each row's new value (same order as `values`).
 * Text becomes numbers where it parses and is dropped where it doesn't; a select becomes a one-item
 * multi-select; text becomes select options by name.
 */
export function convertColumn(prop: Prop, to: PropType, values: unknown[]): { options: PropOption[]; values: unknown[] } {
  const from = prop.type;
  if (from === to) return { options: prop.options, values };
  const fromOpts = hasOptions(from);
  let options: PropOption[] = hasOptions(to) && fromOpts ? prop.options : [];
  const optionFor = (name: string) => {
    const n = name.trim();
    if (!n) return null;
    let o = options.find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (!o) {
      o = { id: `opt-${options.length + 1}-${Math.random().toString(36).slice(2, 7)}`, name: n.slice(0, 100), color: nextColor(options) };
      options = [...options, o];
    }
    return o.id;
  };

  const out = values.map((v): unknown => {
    if (v === null || v === undefined) return null;
    switch (to) {
      case "title":
        return null;
      case "text":
      case "url":
        return textOf(prop, v) || null;
      case "number": {
        if (from === "number") return v;
        if (from !== "text" && from !== "url") return null;
        const n = Number(String(v).trim().replace(/,/g, ""));
        return String(v).trim() && Number.isFinite(n) ? n : null;
      }
      case "select":
      case "status":
        if (fromOpts) return from === "multi_select" ? (strArr(v)[0] ?? null) : v;
        return optionFor(textOf(prop, v));
      case "multi_select":
        if (fromOpts) return from === "multi_select" ? v : [v];
        {
          const ids = textOf(prop, v).split(",").map(optionFor).filter((x): x is string => Boolean(x));
          return ids.length ? [...new Set(ids)] : null;
        }
      case "person":
        return from === "person" ? v : null;
      case "date": {
        const s = textOf(prop, v).trim();
        return isDate(s) ? s : null;
      }
      case "checkbox": {
        if (from === "number") return v !== 0 || null;
        return /^(true|yes|y|x|1|done|checked)$/i.test(textOf(prop, v).trim()) || null;
      }
    }
  });
  return { options, values: out };
}

/* ---------- sort and filter (kept in the URL: ?sort=<propId>:asc&filter=<propId>:<op>:<value>) ---------- */

export const FILTER_OPS = ["equals", "contains", "empty", "not_empty", "checked", "unchecked"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export const OP_LABEL: Record<FilterOp, string> = {
  equals: "is",
  contains: "contains",
  empty: "is empty",
  not_empty: "is not empty",
  checked: "is checked",
  unchecked: "is not checked",
};
export type Sort = { propId: string; dir: "asc" | "desc" };
export type Filter = { propId: string; op: FilterOp; value: string };

/** Which filter operators make sense for a column. */
export function opsFor(t: PropType): FilterOp[] {
  if (t === "checkbox") return ["checked", "unchecked"];
  if (t === "text" || t === "url" || t === "title") return ["contains", "equals", "empty", "not_empty"];
  return ["equals", "empty", "not_empty"];
}

export function parseSort(s: string | null | undefined): Sort | null {
  const m = s?.match(/^([\w-]+):(asc|desc)$/);
  return m ? { propId: m[1], dir: m[2] as Sort["dir"] } : null;
}
export const formatSort = (s: Sort) => `${s.propId}:${s.dir}`;

export function parseFilter(s: string): Filter | null {
  const m = s.match(/^([\w-]+):(\w+)(?::([\s\S]*))?$/);
  if (!m || !(FILTER_OPS as readonly string[]).includes(m[2])) return null;
  return { propId: m[1], op: m[2] as FilterOp, value: m[3] ?? "" };
}
export const formatFilter = (f: Filter) => `${f.propId}:${f.op}${f.op === "equals" || f.op === "contains" ? `:${f.value}` : ""}`;

const valueOf = (row: Row, prop: Prop) => (prop.type === "title" ? row.title || null : (row.props[prop.id] ?? null));
const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || v === false || (Array.isArray(v) && !v.length);

export function matches(row: Row, prop: Prop, f: Filter): boolean {
  const v = valueOf(row, prop);
  switch (f.op) {
    case "empty":
      return isEmpty(v);
    case "not_empty":
      return !isEmpty(v);
    case "checked":
      return v === true;
    case "unchecked":
      return v !== true;
    case "contains":
      return (prop.type === "title" ? String(v ?? "") : textOf(prop, v)).toLowerCase().includes(f.value.toLowerCase());
    case "equals":
      if (Array.isArray(v)) return v.includes(f.value); // multi_select, person: has this one
      if (prop.type === "number") return v !== null && Number(f.value) === v;
      if (prop.type === "text" || prop.type === "url" || prop.type === "title") return String(v ?? "").toLowerCase() === f.value.toLowerCase();
      return v === f.value; // select/status option id, date
  }
}

function compare(prop: Prop, a: unknown, b: unknown): number {
  if (prop.type === "number") return (a as number) - (b as number);
  if (prop.type === "checkbox") return Number(a === true) - Number(b === true);
  if (hasOptions(prop.type)) {
    const idx = (v: unknown) => prop.options.findIndex((o) => o.id === (Array.isArray(v) ? v[0] : v));
    return idx(a) - idx(b);
  }
  if (prop.type === "date") return a! < b! ? -1 : a! > b! ? 1 : 0;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** Filters (all must match) then sorts. Empty values always sort last; ties keep the given (position) order. */
export function applyView(rows: Row[], props: Prop[], view: { sort: Sort | null; filters: Filter[] }): Row[] {
  const byId = new Map(props.map((p) => [p.id, p]));
  let out = rows.filter((r) => view.filters.every((f) => !byId.has(f.propId) || matches(r, byId.get(f.propId)!, f)));
  const sp = view.sort && byId.get(view.sort.propId);
  if (sp) {
    const sign = view.sort!.dir === "asc" ? 1 : -1;
    out = out
      .map((r, i) => ({ r, i, v: valueOf(r, sp) }))
      .sort((x, y) => {
        const ex = isEmpty(x.v) && sp.type !== "checkbox";
        const ey = isEmpty(y.v) && sp.type !== "checkbox";
        if (ex || ey) return ex === ey ? x.i - y.i : ex ? 1 : -1;
        return sign * compare(sp, x.v, y.v) || x.i - y.i;
      })
      .map((x) => x.r);
  }
  return out;
}
