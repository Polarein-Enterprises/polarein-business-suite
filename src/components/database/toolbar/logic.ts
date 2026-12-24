/* Pure helpers of the filter, sort and group editors: what an operator change keeps, which conditions still wait for a value, and the words for an order. */
import type { Prop } from "@/lib/props/types";
import { isGroup, kindOf, MANY_OPS, NO_VALUE, type Condition, type FilterGroup, type FilterOp } from "@/lib/views/spec";

type Shape = "one" | "number" | "group" | "date" | "range" | "relative" | "many";
const SHAPE: Partial<Record<FilterOp, Shape>> = {
  is: "one", is_not: "one", contains: "one", not_contains: "one", starts_with: "one", ends_with: "one",
  eq: "number", neq: "number", gt: "number", lt: "number", gte: "number", lte: "number",
  group_is: "group", group_is_not: "group",
  before: "date", after: "date", on_or_before: "date", on_or_after: "date", between: "range", relative: "relative",
  any_of: "many", none_of: "many", all_of: "many",
};

/** The value after the operator changes: kept where it still fits (is ↔ is not, > ↔ ≥, is → is any of as a one-item list), else cleared. */
export function keepValue(from: FilterOp, to: FilterOp, value: unknown, isDate = false): unknown {
  const shape = (op: FilterOp) => (isDate && op === "is" ? "date" : SHAPE[op]);
  const a = shape(from), b = shape(to);
  if (value === undefined || value === null || value === "" || !a || !b) return undefined;
  if (a === b) return value;
  const relative = (value as { relative?: unknown }).relative !== undefined;
  if (a === "one" && b === "many") return [value];
  if (a === "many" && b === "one") return Array.isArray(value) && value.length === 1 ? value[0] : undefined;
  if (a === "date" && b === "relative") return relative ? value : undefined;
  if (a === "relative" && b === "date") return value;
  if (a === "date" && b === "range") return [value, undefined];
  if (a === "range" && b === "date") return Array.isArray(value) ? (value[0] ?? undefined) : undefined;
  return undefined;
}

const blank = (v: unknown) => v === undefined || v === null || v === "";
/** A condition that needs a value and has none yet: a view doesn't filter by it. */
export const unfinished = (c: Pick<Condition, "op" | "value">) =>
  !NO_VALUE.includes(c.op) && (Array.isArray(c.value) ? (MANY_OPS.includes(c.op) ? c.value.length === 0 : c.value.some(blank)) : blank(c.value));

/** How many conditions of a filter have what they need. */
export const countFinished = (g: FilterGroup): number => g.children.reduce((n, c) => n + (isGroup(c) ? countFinished(c) : unfinished(c) ? 0 : 1), 0);

/** Which pair of order words fits a column (messages databaseViews.sort.order): the stored value stays asc / desc. Groups put ticked boxes first and keep a multi-select's option order. */
export function orderWords(p: Pick<Prop, "type" | "config"> | null | undefined, group = false): "text" | "number" | "date" | "option" | "checkbox" | "checkedFirst" | "other" {
  if (!p) return "other";
  const kind = kindOf(p);
  if (kind === "number" || kind === "date") return kind;
  if (kind === "select" || kind === "status" || (group && p.type === "multi_select")) return "option";
  if (kind === "checkbox") return group ? "checkedFirst" : "checkbox";
  return kind === "none" ? "other" : "text";
}
