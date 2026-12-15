/*
 * Sub-table columns: per row, an inline database that lives in that row's page body. The column keeps the template
 * every row's table is made from (so they look alike); a row's pointer to its table is the cell value
 * (pages.props[propId] = database id), and what the cell shows (item count, progress) is read on demand
 * (server/subtable.ts) into row.computed[propId] = SubtableValue. Pure, so server, client and tests share it.
 */
import { groupOf } from "./props/registry";
import type { Prop, PropOption } from "./props/types";

export type SubtableValue = { n: number; done: number; total: number; db: string };
type Col = { name: string; type: Prop["type"]; options?: PropOption[] };

/** Templates a Sub-table column can be made from: the first column names the items. */
export const SUBTABLE_TEMPLATES = {
  checklist: { label: "Checklist", hint: "Name and Done", columns: [{ name: "Name", type: "title" }, { name: "Done", type: "checkbox" }] as Col[] },
  tasks: { label: "Tasks", hint: "Name and Status", columns: [{ name: "Name", type: "title" }, { name: "Status", type: "status" }] as Col[] },
  list: { label: "List", hint: "Name and Notes", columns: [{ name: "Name", type: "title" }, { name: "Notes", type: "text" }] as Col[] },
};
export type SubtableTemplate = keyof typeof SUBTABLE_TEMPLATES;
export const templateOf = (p: { config?: { subtable?: { template?: string } } }): SubtableTemplate => {
  const t = p.config?.subtable?.template;
  return t && t in SUBTABLE_TEMPLATES ? (t as SubtableTemplate) : "checklist";
};

/** Items in a sub-table and, when it has a Checkbox (else a Status), how many are done. `total` 0: nothing to show progress for. */
export function subtableStats(props: Pick<Prop, "id" | "type" | "options">[], rows: { props: Record<string, unknown> | null }[]): Pick<SubtableValue, "n" | "done" | "total"> {
  const n = rows.length;
  const box = props.find((p) => p.type === "checkbox");
  if (box) return { n, done: rows.filter((r) => r.props?.[box.id] === true).length, total: n };
  const status = props.find((p) => p.type === "status");
  if (status) return { n, done: rows.filter((r) => { const o = status.options.find((x) => x.id === r.props?.[status.id]); return o && groupOf(status, o) === "complete"; }).length, total: n };
  return { n, done: 0, total: 0 };
}

/**
 * The table a row's Sub-table cell shows: the one it points at while that is still inside the row's page; otherwise
 * the row page's only inline database no other Sub-table cell of the row points at; otherwise none (made on first use).
 */
export function resolveSubtable(pointer: unknown, rowPointers: unknown[], inlineChildren: string[]): string | null {
  if (typeof pointer === "string" && inlineChildren.includes(pointer)) return pointer;
  const taken = new Set(rowPointers.filter((x): x is string => typeof x === "string"));
  const free = inlineChildren.filter((id) => !taken.has(id));
  return free.length === 1 ? free[0] : null;
}

/** The count a Sub-table cell holds for sorting, filtering, calculations and formulas (null: no table yet). */
export const subtableCount = (v: unknown): number | null => (v && typeof v === "object" && typeof (v as SubtableValue).n === "number" ? (v as SubtableValue).n : null);
