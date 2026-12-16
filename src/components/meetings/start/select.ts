/** macOS-style list selection for the attendee picker: pure, so it can be tested without a DOM. */
export type Selection = { ids: ReadonlySet<string>; anchor: string | null };

/**
 * A click on `id` in the visible `order`: plain replaces the selection, `toggle` (Cmd/Ctrl) flips one row and moves
 * the anchor, `range` (Shift) selects anchor..id (added to the current selection when `toggle` is also held).
 * Selected ids that are filtered out of `order` are kept by toggle and range, dropped by a plain click, as in Finder.
 */
export function pick(order: string[], cur: Selection, id: string, mods: { toggle?: boolean; range?: boolean } = {}): Selection {
  const to = order.indexOf(id);
  const from = cur.anchor === null ? -1 : order.indexOf(cur.anchor);
  if (mods.range && from >= 0 && to >= 0) {
    const run = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    return { ids: new Set([...(mods.toggle ? cur.ids : []), ...run]), anchor: cur.anchor };
  }
  if (mods.toggle) {
    const ids = new Set(cur.ids);
    if (!ids.delete(id)) ids.add(id);
    return { ids, anchor: id };
  }
  return { ids: new Set([id]), anchor: id };
}

/** Cmd/Ctrl+A: everything visible, plus what was already selected out of view. */
export const selectAll = (order: string[], cur: Selection): Selection => ({ ids: new Set([...cur.ids, ...order]), anchor: cur.anchor ?? order[0] ?? null });

/** Arrow keys: the next focused row, clamped to the list. */
export const step = (order: string[], focus: string | null, delta: 1 | -1): string | null => {
  if (!order.length) return null;
  const i = focus === null ? -1 : order.indexOf(focus);
  return order[Math.max(0, Math.min(order.length - 1, i < 0 ? (delta > 0 ? 0 : order.length - 1) : i + delta))];
};
