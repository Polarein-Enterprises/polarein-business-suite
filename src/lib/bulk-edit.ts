/* PBS-7.2.8: Notion-style bulk editing — one value applied to many rows, and row selection (click, Cmd-click, Shift-click). */

export type BulkMode = "add" | "replace";

/** Types whose value is a list, where "Add" keeps each row's values and appends the new ones. */
export const canAdd = (type: string, limitOne = false) => !limitOne && (type === "person" || type === "multi_select" || type === "relation");

const keyOf = (x: unknown) => (typeof x === "string" ? x : x && typeof x === "object" && "id" in x ? String((x as { id: unknown }).id) : JSON.stringify(x));

/**
 * The value each row gets when `value` is applied to all of them. Replace: every row gets `value`.
 * Add (list types): each row keeps its own items and gains the new ones it doesn't have yet (matched by id).
 */
export function bulkValues(rows: { id: string; value: unknown }[], value: unknown, mode: BulkMode): { rowId: string; value: unknown }[] {
  return rows.map((r) => {
    if (mode !== "add" || (value !== null && !Array.isArray(value))) return { rowId: r.id, value };
    const have = Array.isArray(r.value) ? r.value : [];
    const seen = new Set(have.map(keyOf));
    const next = [...have, ...(value ?? []).filter((x: unknown) => !seen.has(keyOf(x)))];
    return { rowId: r.id, value: next.length ? next : null };
  });
}

/**
 * Next row selection after a click on `id`. `only` selects just it, `toggle` (Cmd/checkbox) flips it,
 * `range` (Shift) adds everything between the anchor and it in display order.
 */
export function nextSelection(order: string[], selected: string[], anchor: string | null, id: string, how: "only" | "toggle" | "range"): string[] {
  if (how === "only") return [id];
  if (how === "toggle") return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
  const a = anchor ? order.indexOf(anchor) : -1;
  const b = order.indexOf(id);
  if (a < 0 || b < 0) return selected.includes(id) ? selected : [...selected, id];
  const span = order.slice(Math.min(a, b), Math.max(a, b) + 1);
  return [...selected, ...span.filter((x) => !selected.includes(x))];
}
