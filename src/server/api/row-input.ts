/*
 * 7.7 SN-11 (card logic 5): a row is written and queried by field id or exact current name, a select value by option id or name. Only
 * the fields the token owner can see resolve, so a hidden field answers like one that doesn't exist. `filter` and `sort` are the views
 * engine's own shapes (src/lib/views/spec.ts).
 */
import { hasOptionValues, optionId, optionIds } from "@/lib/props/option-names";
import type { Prop } from "@/lib/props/types";
import { defaultSpec, isGroup, kindOf, MANY_OPS, NO_VALUE, opsFor, RELATIVE_DATES, validateViewSpec, type Condition, type FilterGroup, type ViewSpec } from "@/lib/views/spec";

export class InputError extends Error {
  constructor(message: string, public field: string) {
    super(message);
  }
}

function fieldFor(props: Prop[], key: string, at: string): Prop {
  const byId = props.find((p) => p.id === key);
  if (byId) return byId;
  const named = props.filter((p) => p.name === key);
  if (named.length > 1) throw new InputError(`More than one field is called "${key}". Use an id: ${named.map((p) => p.id).join(", ")}.`, at);
  if (!named.length) throw new InputError("That field doesn't exist in this table.", at);
  return named[0];
}

/** options' own rule, its refusal pointed at the field. */
function withOption(p: Prop, v: unknown, at: string, read: (p: Prop, v: unknown) => unknown = optionId): unknown {
  try {
    return read(p, v);
  } catch (e) {
    throw new InputError((e as Error).message, at);
  }
}

/** `{"Name": "...", "Status": "New"}` as cells by id, and the title apart (it is the row page's name, not a cell). */
export function rowValues(props: Prop[], input: Record<string, unknown>, title?: string): { title: string | undefined; cells: Record<string, unknown> } {
  const cells: Record<string, unknown> = {};
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(input)) {
    const at = `properties.${key}`;
    const p = fieldFor(props, key, at);
    if (seen.has(p.id) || (p.type === "title" && title !== undefined)) throw new InputError("That field was sent twice.", at);
    seen.add(p.id);
    if (p.type === "title") {
      if (value !== null && (typeof value !== "string" || value.length > 500)) throw new InputError("The title is text, up to 500 characters.", at);
      title = value ?? "";
    } else cells[p.id] = hasOptionValues(p) ? withOption(p, value, at, optionIds) : value;
  }
  return { title, cells };
}

const DATE = /^\d{4}-\d{2}-\d{2}/;
const isDate = (v: unknown) => (typeof v === "string" && DATE.test(v)) || RELATIVE_DATES.includes((v as { relative?: (typeof RELATIVE_DATES)[number] } | null)?.relative!);

/** The engine ignores a condition it can't run; an API caller must be told instead, or it gets every row back. */
function condition(props: Prop[], raw: Condition): Condition {
  const p = fieldFor(props, String(raw?.propId), "filter");
  if (!opsFor(p).includes(raw.op)) throw new InputError(`"${String(raw.op)}" doesn't apply to "${p.name}".`, "filter");
  if (NO_VALUE.includes(raw.op)) return { propId: p.id, op: raw.op };
  let value = raw.value;
  const kind = kindOf(p);
  if (value === undefined || value === null || value === "") throw new InputError(`"${p.name}" needs a value.`, "filter");
  if (MANY_OPS.includes(raw.op)) {
    const options = hasOptionValues(p);
    const ok = (x: unknown) => (typeof x === "string" && x !== "") || (!options && (x as { token?: unknown } | null)?.token === "me" && Object.keys(x as object).length === 1);
    if (!Array.isArray(value) || !value.length || value.length > 100 || !value.every(ok)) throw new InputError(`"${String(raw.op)}" on "${p.name}" needs a list of 1 to 100 ${options ? "option names or ids" : 'person ids (or {"token":"me"})'}.`, "filter");
    return { propId: p.id, op: raw.op, value: options ? value.map((x) => withOption(p, x, "filter")) : value.map((x) => (typeof x === "string" ? x : { token: "me" })) };
  }
  if (kind === "number" && !Number.isFinite(Number(value))) throw new InputError(`"${p.name}" needs a number.`, "filter");
  if (kind === "date" && !(raw.op === "between" ? Array.isArray(value) && value.length === 2 && value.every(isDate) : isDate(value))) throw new InputError(`"${p.name}" needs a date as YYYY-MM-DD.`, "filter");
  if (hasOptionValues(p) && raw.op !== "group_is" && raw.op !== "group_is_not") value = withOption(p, value, "filter");
  return { propId: p.id, op: raw.op, value };
}

function filterOf(props: Prop[], g: FilterGroup, depth = 1): FilterGroup {
  if (!g || !Array.isArray(g.children) || (g.op !== "and" && g.op !== "or") || depth > 3 || g.children.length > 50) throw new InputError('filter is {"op":"and"|"or","children":[...]}, at most 3 levels deep.', "filter");
  return { op: g.op, children: g.children.map((c) => (c && typeof c === "object" && isGroup(c) ? filterOf(props, c, depth + 1) : condition(props, c as Condition))) };
}

function parse(text: string, field: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new InputError(`${field} isn't valid JSON.`, field);
  }
}

/** The view a row query runs: every row in the table's order, filtered and sorted as asked. */
export function querySpec(props: Prop[], filter: string | null, sort: string | null): ViewSpec {
  const spec = defaultSpec();
  if (filter) spec.filter = filterOf(props, parse(filter, "filter") as FilterGroup);
  if (sort) {
    const s = parse(sort, "sort");
    if (!Array.isArray(s) || s.length > 10 || s.some((x) => x?.dir !== "asc" && x?.dir !== "desc")) throw new InputError('sort is [{"propId":"Name","dir":"asc"|"desc"}], at most 10.', "sort");
    spec.sorts = s.map((x) => ({ propId: fieldFor(props, String(x.propId), "sort").id, dir: x.dir }));
  }
  return validateViewSpec(spec, props);
}
