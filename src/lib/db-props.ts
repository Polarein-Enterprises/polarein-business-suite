/*
 * Compatibility layer: the property registry now lives in src/lib/props (workspace-plan §3.2). Existing imports keep
 * working through these re-exports; move callers to "@/lib/props/registry" and delete this file once they have.
 * The URL sort and filter below are the pre-views table's; 1C's src/lib/views replaces them.
 */
import { REGISTRY, textOf, valueOf as read, type AnyProp, type AnyRow } from "./props/registry";
import type { PropType } from "./props/types";

export {
  COLOR_VAR,
  OPTION_COLORS,
  PROP_TYPES,
  cleanValue,
  convert as convertColumn,
  hasOptions,
  nextColor,
  textOf,
} from "./props/registry";
export type { OptionColor, PropOption, PropType } from "./props/types";
/** Config and description are optional here so callers that predate them still type-check. */
export type Prop = AnyProp;
export type Row = AnyRow;

export const TYPE_LABEL = Object.fromEntries(Object.entries(REGISTRY).map(([k, d]) => [k, d.label])) as Record<PropType, string>;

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

const valueOf = (row: Row, prop: Prop) => read(row, prop);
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

const compare = (prop: Prop, a: unknown, b: unknown) => REGISTRY[prop.type].compare(prop, a, b);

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
