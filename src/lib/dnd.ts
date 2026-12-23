/*
 * Drag-and-drop maths, kept pure so it is tested on its own (src/components/dnd/DndProvider.tsx does the rest).
 *
 * The page tree drags like a macOS outline view: the dragged block (a row plus its open children) is the dimmed
 * placeholder, and it slides to the gap where it will land while the rows in between slide aside. The pointer is
 * read against the layout as it is drawn, gap included, so opening a gap never moves the row under the pointer
 * into a different zone: no flicker. A row's top quarter puts the gap before it, its bottom quarter after it,
 * the middle half points at the row itself (held ~500 ms, that nests).
 */

export type Box = { top: number; height: number };
export type TreeItemKind = "row" | "header" | "empty";

/** Normalises a gap index: right after the block is the same place as where it started. */
const norm = (at: number, b0: number, b1: number) => (at === b1 + 1 ? b0 : at);

/**
 * Vertical shift of each item when the block `items[b0..b1]` is moved to sit right before `items[at]`
 * (`at` = items.length: the end; `at` = b0: where it started). Items between the start and the gap slide by the
 * block's height; the block itself slides to the gap.
 */
export function treeShifts(items: Box[], b0: number, b1: number, at: number): number[] {
  at = norm(at, b0, b1);
  const blockH = items[b1].top + items[b1].height - items[b0].top;
  const last = items[items.length - 1];
  const end = last ? last.top + last.height : 0;
  const dest = at <= b0 ? items[at].top : (at < items.length ? items[at].top : end) - blockH;
  return items.map((_, i) => (i >= b0 && i <= b1 ? dest - items[b0].top : (i > b1 ? -blockH : 0) + (i >= at ? blockH : 0)));
}

export type TreeHit =
  /** Over the gap, or between items: keep what we have. */
  | { type: "keep" }
  /** Put the gap before (top quarter) or after (bottom quarter) `items[index]`; `at` feeds treeShifts. */
  | { type: "gap"; at: number; where: "before" | "after"; index: number }
  /** Over the middle of a row (nest after a hold), or over a section header (drop at its top level). */
  | { type: "on"; index: number };

/** What the pointer at `y` (same coordinates as the boxes) points at, with the block currently moved to `at`. */
export function treeHit(items: (Box & { kind: TreeItemKind })[], b0: number, b1: number, at: number, y: number): TreeHit {
  at = norm(at, b0, b1);
  const s = treeShifts(items, b0, b1, at);
  const gapTop = items[b0].top + s[b0];
  const blockH = items[b1].top + items[b1].height - items[b0].top;
  if (y >= gapTop && y < gapTop + blockH) return { type: "keep" };
  for (let i = 0; i < items.length; i++) {
    if (i >= b0 && i <= b1) continue;
    const it = items[i];
    const top = it.top + s[i];
    if (y < top || y >= top + it.height) continue;
    if (it.kind === "header") return { type: "on", index: i };
    if (it.kind === "empty") return { type: "gap", at: norm(i, b0, b1), where: "before", index: i };
    const rel = (y - top) / it.height;
    if (rel < 0.25) return { type: "gap", at: norm(i, b0, b1), where: "before", index: i };
    if (rel >= 0.75) return { type: "gap", at: norm(i + 1, b0, b1), where: "after", index: i };
    return { type: "on", index: i };
  }
  return { type: "keep" };
}

/** A visible tree row, in display order. `home` is its teamspace id, or null for My pages. */
export type TreeRow = { id: string; parentId: string | null; home: string | null; depth: number };
export type Placement = { parentId: string | null; home: string | null; beforeId: string | null; afterId: string | null; depth: number };

/**
 * Where a drop at a gap lands, for movePage. `rows` are the visible rows without the dragged block. Before X: X's
 * sibling, just above it. After Y: Y's first child if Y is open with children, else its sibling just below.
 */
export function placement(rows: TreeRow[], anchorId: string, where: "before" | "after"): Placement | null {
  const i = rows.findIndex((r) => r.id === anchorId);
  if (i < 0) return null;
  const x = rows[i];
  const sibs = (r: TreeRow) => rows.filter((s) => s.parentId === r.parentId && (r.parentId !== null || s.home === r.home));
  if (where === "after" && rows[i + 1]?.parentId === x.id) return { parentId: x.id, home: x.home, beforeId: null, afterId: rows[i + 1].id, depth: x.depth + 1 };
  const list = sibs(x);
  const j = list.indexOf(x);
  return where === "before"
    ? { parentId: x.parentId, home: x.home, beforeId: list[j - 1]?.id ?? null, afterId: x.id, depth: x.depth }
    : { parentId: x.parentId, home: x.home, beforeId: x.id, afterId: list[j + 1]?.id ?? null, depth: x.depth };
}

/**
 * Dropping `dragId` before or after `targetId` in a list (`ids` in display order): the two neighbours it
 * lands between, for fractional-indexing. Null when nothing would move.
 */
export function dropNeighbours(ids: string[], dragId: string, targetId: string, where: "before" | "after"): { beforeId: string | null; afterId: string | null } | null {
  if (dragId === targetId) return null;
  const rest = ids.filter((id) => id !== dragId);
  const i = rest.indexOf(targetId);
  if (i < 0) return null;
  const at = where === "before" ? i : i + 1;
  const r = { beforeId: rest[at - 1] ?? null, afterId: rest[at] ?? null };
  const from = ids.indexOf(dragId);
  if (from >= 0 && (ids[from - 1] ?? null) === r.beforeId && (ids[from + 1] ?? null) === r.afterId) return null;
  return r;
}

/** A sortable drop (dnd-kit semantics: the item takes the over item's place) as neighbours for the server. */
export function sortDrop(ids: string[], dragId: string, overId: string) {
  return dropNeighbours(ids, dragId, overId, ids.indexOf(dragId) < ids.indexOf(overId) ? "after" : "before");
}


/**
 * Whether a drag may auto-scroll this element. The sidebar is sticky: scrolling the page under a drag over it moves dnd-kit's
 * idea of its rows and targets away from where they are (a drop on Trash landed in the tree), so the page itself only
 * scrolls while the pointer is beside the sidebar.
 */
export const mayDragScroll = (isPage: boolean, pointerX: number, sidebarRight: number) => !isPage || pointerX > sidebarRight;
