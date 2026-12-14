/*
 * Smart guides for the board block: snap a moving or resizing box's edges and centre lines to the
 * same lines of the other boxes and of the board itself. Pure maths, no DOM (board-snap.test.ts).
 */
export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };
export type Lines = { x: number[]; y: number[] };
export type Corner = "nw" | "ne" | "sw" | "se";

export const SNAP_PX = 6;

const xs = (r: Rect) => [r.x, r.x + r.w / 2, r.x + r.w];
const ys = (r: Rect) => [r.y, r.y + r.h / 2, r.y + r.h];

/** Lines a box can snap to: every other box's left, centre, right / top, middle, bottom, and the board's. */
export function snapLines(others: Rect[], board: Size): Lines {
  const all = [{ x: 0, y: 0, ...board }, ...others];
  return { x: all.flatMap(xs), y: all.flatMap(ys) };
}

/** The smallest shift (|shift| ≤ threshold) that puts one of `from` exactly on one of `to`, or null. */
export function nearest(from: number[], to: number[], threshold = SNAP_PX): number | null {
  let best: number | null = null;
  for (const f of from)
    for (const t of to) {
      const d = t - f;
      if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
  return best;
}

/** The target lines `r` now sits on: the guides to draw. */
export function guidesFor(r: Rect, lines: Lines): Lines {
  const on = (from: number[], to: number[]) => [...new Set(to.filter((t) => from.some((f) => Math.abs(f - t) < 0.5)))];
  return { x: on(xs(r), lines.x), y: on(ys(r), lines.y) };
}

/** Snap a dragged box: any of its three vertical and three horizontal lines to the nearest target line. */
export function snapMove(r: Rect, lines: Lines, threshold = SNAP_PX): { rect: Rect; guides: Lines } {
  const dx = nearest(xs(r), lines.x, threshold) ?? 0;
  const dy = nearest(ys(r), lines.y, threshold) ?? 0;
  const rect = { ...r, x: r.x + dx, y: r.y + dy };
  return { rect, guides: guidesFor(rect, lines) };
}

/**
 * Snap a box being resized from `corner`: only the two edges that move snap. With `aspect` (w / h),
 * the axis that snapped closer wins and the other follows it, keeping the ratio.
 */
export function snapResize(r: Rect, corner: Corner, lines: Lines, aspect?: number, threshold = SNAP_PX): { rect: Rect; guides: Lines } {
  const east = corner.endsWith("e"), south = corner.startsWith("s");
  const dx = nearest([east ? r.x + r.w : r.x], lines.x, threshold);
  const dy = nearest([south ? r.y + r.h : r.y], lines.y, threshold);
  let { x, y, w, h } = r;
  if (dx !== null) east ? (w += dx) : ((x += dx), (w -= dx));
  if (dy !== null) south ? (h += dy) : ((y += dy), (h -= dy));
  if (aspect) {
    if (dy !== null && (dx === null || Math.abs(dy) < Math.abs(dx))) {
      const nw = h * aspect;
      if (!east) x += w - nw;
      w = nw;
    } else {
      const nh = w / aspect;
      if (!south) y += h - nh;
      h = nh;
    }
  }
  const rect = { x, y, w, h };
  return { rect, guides: guidesFor(rect, lines) };
}
