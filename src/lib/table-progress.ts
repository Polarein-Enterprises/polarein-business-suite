/*
 * Teamspace progress "From a table" (src/server/teamspace-progress.ts). Pure, so it is tested on its own.
 * The rule:
 * - the table's first status column says where a row is; a row is done when its option is in the Complete group;
 * - a cancelled row (an option named "Cancelled") is out of scope: in neither done nor total;
 * - a row with no status is open;
 * - % = floor(100 × done / total), so it never shows 100 before the last row is done. No rows in scope: null.
 * Module bars: the same tally per option of the column named "Module" (else the first select), in option order.
 */
import { groupOf } from "@/lib/props/registry";
import type { Prop } from "@/lib/props/types";

type Row = { props: Record<string, unknown> | null };
export type Tally = { done: number; total: number; percent: number | null };

export const isCancelled = (name: string) => /^cancel+ed$/i.test(name.trim());

/** `hidden`: columns the reader can't see (AC-25). The overall numbers stay; what would name or date such a column is left out. */
export function tableProgress(props: Prop[], rows: Row[], hidden: Set<string> = new Set()) {
  const sp = props.find((p) => p.type === "status");
  if (!sp) return null;
  const mp = props.find((p) => p.type === "select" && /^modules?$/i.test(p.name.trim())) ?? props.find((p) => p.type === "select");
  const due = props.find((p) => p.type === "date" && /^due/i.test(p.name.trim()) && !hidden.has(p.id));
  const state = (r: Row) => {
    const o = sp.options.find((x) => x.id === r.props?.[sp.id]);
    if (!o) return "open";
    if (isCancelled(o.name)) return "out";
    return groupOf(sp, o) === "complete" ? "done" : "open";
  };
  const tally = (rs: Row[]): Tally => {
    const states = rs.map(state).filter((s) => s !== "out");
    const done = states.filter((s) => s === "done").length;
    return { done, total: states.length, percent: states.length ? Math.floor((100 * done) / states.length) : null };
  };
  return {
    ...tally(rows),
    /** Rows per status option, in option order, cancelled included. */
    byStatus: (hidden.has(sp.id) ? [] : sp.options).map((o) => ({ id: o.id, name: o.name, count: rows.filter((r) => r.props?.[sp.id] === o.id).length, cancelled: isCancelled(o.name) })),
    /** One tally per module, with its latest due date (dates are "YYYY-MM-DD", so they sort as text). */
    modules: (hidden.has(sp.id) || hidden.has(mp?.id ?? "") ? [] : (mp?.options ?? [])).map((o) => {
      const rs = rows.filter((r) => r.props?.[mp!.id] === o.id);
      const dues = due ? rs.map((r) => r.props?.[due.id]).filter((d): d is string => typeof d === "string").map((d) => d.slice(0, 10)).sort() : [];
      return { id: o.id, name: o.name, ...tally(rs), dueDate: dues.at(-1) ?? null };
    }),
  };
}
export type TableProgress = NonNullable<ReturnType<typeof tableProgress>>;
