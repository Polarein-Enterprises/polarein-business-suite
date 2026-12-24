/*
 * When a view's filter is an access limit (a view shared with a client; 7.9 recipients must use this too), every stored
 * condition has to apply exactly as saved. The view engine skips or drops what it can't apply, which only widens the
 * rows, so a limit checks first and shows nothing when anything is off. Pure.
 */
import { STATE_OPTIONS } from "@/lib/props/more";
import type { Prop } from "@/lib/props/types";
import { isGroup, kindOf, MANY_OPS, MAX_CONDITIONS, MAX_DAYS, MAX_DEPTH, NO_VALUE, opsFor, RELATIVE_DATES, type Condition, type FilterGroup } from "./spec";

export type FilterProblem = { reason: "column_deleted" | "column_changed" | "value_gone" | "column_type" | "working" | "too_deep" | "rows_failed" | "broken"; column?: string; count?: number };

/** `people`: active people of the workspace. `rows`: live rows a relation may name. `unreadable`: columns whose values the reader can't load. */
export type Known = { people: Set<string>; rows: Set<string>; unreadable: Set<string> };

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(`${v.slice(0, 10)}T00:00:00Z`));
function isDateValue(v: unknown): boolean {
  if (typeof v === "string") return isDay(v);
  const r = v as { relative?: unknown; n?: unknown } | null;
  if (!RELATIVE_DATES.includes(r?.relative as never)) return false;
  return r!.n === undefined || (Number.isInteger(r!.n) && (r!.n as number) >= 1 && (r!.n as number) <= MAX_DAYS);
}

/** An option, person or row id: left in a condition on a text column, the column was retyped under it ("is not <id>" then matches everything). */
const ID_LIKE = /^([0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f-]{27})$/i;
const GROUPS = new Set(["todo", "in_progress", "complete"]);
const PEOPLE = new Set(["person", "created_by", "edited_by"]);

function valueHolds(c: Condition, p: Prop, known: Known): boolean {
  const v = c.value;
  // A list: filled, and every item an option or active person of this column (or "me"). The engine skips anything else, which would show every row.
  if (MANY_OPS.includes(c.op)) return Array.isArray(v) && v.length > 0 && v.every((x) => valueHolds({ ...c, op: p.type === "multi_select" || PEOPLE.has(p.type) ? "contains" : "is", value: x }, p, known));
  if (Array.isArray(v) && c.op !== "between") return false;
  const token = (v as { token?: unknown } | null)?.token;
  if (token === "me") return PEOPLE.has(p.type);
  if (token === "my_company") return p.type === "relation";
  switch (kindOf(p)) {
    case "text": return (typeof v === "string" && v !== "") || typeof v === "number";
    case "number": return (typeof v === "number" || (typeof v === "string" && v.trim() !== "")) && Number.isFinite(Number(v));
    case "select": case "status": {
      if (c.op === "group_is" || c.op === "group_is_not") return GROUPS.has(v as string);
      return (STATE_OPTIONS[p.type as keyof typeof STATE_OPTIONS] ?? p.options).some((o) => o.id === v);
    }
    case "list": {
      if (typeof v !== "string" || !v) return false;
      if (p.type === "multi_select") return p.options.some((o) => o.id === v);
      if (PEOPLE.has(p.type)) return known.people.has(v);
      return p.type !== "relation" || known.rows.has(v);
    }
    case "date": return c.op === "between" ? Array.isArray(v) && v.length === 2 && v.every(isDateValue) : isDateValue(v);
    default: return false;
  }
}

/** The first stored condition that can't be applied as saved, or null when the whole filter holds. `raw` is the stored JSON. */
export function filterProblem(raw: unknown, props: Prop[], known: Known): FilterProblem | null {
  const byId = new Map(props.map((p) => [p.id, p]));
  let count = 0;
  const walk = (node: unknown, depth: number): FilterProblem | null => {
    const g = node as FilterGroup | null;
    if (!g || (g.op !== "and" && g.op !== "or") || !Array.isArray(g.children) || depth > MAX_DEPTH) return { reason: "broken" };
    for (const c of g.children) {
      if (!c || typeof c !== "object") return { reason: "broken" };
      if (isGroup(c)) {
        const inner = walk(c, depth + 1);
        if (inner) return inner;
        continue;
      }
      if (++count > MAX_CONDITIONS) return { reason: "broken" };
      const p = byId.get(c.propId);
      if (!p) return { reason: "column_deleted" };
      if (known.unreadable.has(p.id)) return { reason: "column_type", column: p.name };
      if (c.type !== undefined && c.type !== p.type) return { reason: "column_changed", column: p.name };
      if (!opsFor(p).includes(c.op)) return { reason: "column_changed", column: p.name };
      if (kindOf(p) === "text" && (c.op === "is_not" || c.op === "not_contains") && ID_LIKE.test(String(c.value))) return { reason: "column_changed", column: p.name };
      if (!NO_VALUE.includes(c.op) && !valueHolds(c, p, known)) return { reason: "value_gone", column: p.name };
    }
    return null;
  };
  return raw === undefined || raw === null ? null : walk(raw, 1);
}

/** Every value a filter compares against, to look up which people and rows still exist. */
export function filterValues(raw: unknown): string[] {
  const g = raw as { children?: unknown[]; value?: unknown } | null;
  if (Array.isArray(g?.children)) return g.children.flatMap(filterValues);
  return [g?.value].flat().filter((v): v is string => typeof v === "string"); // a list's ids too; tokens and relative dates are no ids
}

/** Key order doesn't matter: jsonb reorders it. */
const sameAs = (c: Condition) => JSON.stringify([c.propId, c.op, c.value ?? null], (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
const conditionsIn = (g: unknown): Condition[] => {
  const x = g as { children?: unknown[]; propId?: unknown } | null;
  if (Array.isArray(x?.children)) return x.children.flatMap(conditionsIn);
  return typeof x?.propId === "string" ? [x as Condition] : [];
};

/**
 * The filter to store: each condition carries the column type it was saved for. A condition already stored keeps its
 * type; a new or edited one, and one marked as retyped (the person is saving the view or share again), gets the
 * column's type now. A type sent by the client is ignored.
 */
export function stampFilter(next: FilterGroup, stored: unknown, props: Pick<Prop, "id" | "type">[]): FilterGroup {
  const kept = new Map(conditionsIn(stored).map((c) => [sameAs(c), c.type]));
  const now = new Map(props.map((p) => [p.id, p.type as string]));
  const walk = (g: FilterGroup): FilterGroup => ({
    op: g.op,
    children: g.children.map((c) => {
      if (isGroup(c)) return walk(c);
      const { type: _, ...rest } = c;
      // Saving the view or share again accepts a condition whose column was retyped: it takes the column's type as it is now.
      const old = kept.get(sameAs(c));
      const type = (old === RETYPED ? undefined : old) ?? now.get(c.propId);
      return type ? { ...rest, type } : rest;
    }),
  });
  return walk(next);
}

/** The columns the filters name. */
export const filterColumns = (...filters: unknown[]): string[] => [...new Set(filters.flatMap(conditionsIn).map((c) => c.propId))];

/** Of `ids`, the columns whose values are worked out and stored (a progress column stands for the one it reads). */
export function computedColumns(props: Prop[], ids: string[]): string[] {
  const byId = new Map(props.map((p) => [p.id, p]));
  return ids.flatMap((id) => {
    const p = byId.get(id);
    const from = p?.type === "progress" ? byId.get(p.config.progress?.source ?? "") : p;
    return from && (from.type === "formula" || from.type === "rollup") ? [from.id] : [];
  });
}

/** A limit may read a row's worked-out value only when there is one and nothing in it failed or was left out. */
export const workedOut = (computed: Record<string, unknown> | null | undefined, ids: string[]) =>
  ids.every((id) => {
    const c = computed ?? {};
    const v = c[id] as { error?: unknown } | null | undefined;
    return id in c && !(`${id}:skipped` in c) && !(typeof v === "object" && v !== null && "error" in v);
  });

/** The stamp of a condition whose column was retyped under it: no column has this type, so it stays broken until saved again. */
export const RETYPED = "retyped";

/** Marks every condition on `propId`, in place. Call on every retype: retyping back does not bring the values back. */
export function markRetyped(filter: unknown, propId: string): boolean {
  let changed = false;
  for (const c of conditionsIn(filter)) if (c.propId === propId && c.type !== RETYPED) (c.type = RETYPED), (changed = true);
  return changed;
}
