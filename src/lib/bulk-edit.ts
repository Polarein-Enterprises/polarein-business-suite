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

/* PBS-7.2.1 grid undo: a step is what some cells held before an edit and what the edit wrote. */
export type CellSnap = { cells: { rowId: string; propId: string; value: unknown }[]; titles: { rowId: string; title: string }[] };
export type History<T> = { past: T[]; future: T[] };

/** What `cells` and `titles` hold now in `rows` (a missing value is null, a missing title ""). */
export function snapshot(rows: Map<string, { title: string; props: Record<string, unknown> }>, cells: { rowId: string; propId: string }[], titles: { rowId: string }[] = []): CellSnap {
  return {
    cells: cells.map((c) => ({ rowId: c.rowId, propId: c.propId, value: rows.get(c.rowId)?.props[c.propId] ?? null })),
    titles: titles.map((t) => ({ rowId: t.rowId, title: rows.get(t.rowId)?.title ?? "" })),
  };
}

/** A new step becomes the latest undo and drops the redo list. Keeps the last `cap`. */
export const pushStep = <T>(h: History<T>, step: T, cap = 50): History<T> => ({ past: [...h.past, step].slice(-cap), future: [] });

/** Undo moves the latest step to the redo list; redo moves it back. `step` is null when there is nothing to move. */
export function moveStep<T>(h: History<T>, dir: "undo" | "redo"): { h: History<T>; step: T | null } {
  const step = (dir === "undo" ? h.past : h.future).at(-1);
  if (step === undefined) return { h, step: null };
  return dir === "undo" ? { h: { past: h.past.slice(0, -1), future: [...h.future, step] }, step } : { h: { past: [...h.past, step], future: h.future.slice(0, -1) }, step };
}
