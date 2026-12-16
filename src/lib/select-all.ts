/*
 * Cmd/Ctrl+A is progressive, like Notion: each press widens the selection one step. These decide which step the next
 * press takes, so the DOM code (editor, title, grid) stays a thin switch.
 */

/** Text of a block's inline content (links nest their runs); null when the block has no inline content (a database, an image). */
export function inlineText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  return content.map((c: { text?: string; content?: unknown }) => (typeof c.text === "string" ? c.text : (inlineText(c.content) ?? ""))).join("");
}

/** In the page editor: the block's own text first, then every block. An empty or non-text block, or text already covered, goes straight to all. */
export function editorStep(s: { blockText: string | null; selectedText: string; multiBlock: boolean; allBlocks: boolean }): "text" | "all" | "none" {
  if (s.allBlocks) return "none";
  if (s.multiBlock || !s.blockText) return "all";
  return s.selectedText === s.blockText ? "all" : "text";
}

/** In the title: its text first, then the body's blocks. An empty title goes straight on. */
export function titleStep(s: { value: string; start: number; end: number }): "text" | "blocks" {
  return s.value && !(s.start === 0 && s.end === s.value.length) ? "text" : "blocks";
}

/** In a table: every cell of the view, then every row (the checkboxes, so the bulk bar shows). */
export function gridStep(s: { rows: number; cols: number; range: { r0: number; c0: number; r1: number; c1: number } | null; picked: number }): "cells" | "rows" | "none" {
  if (!s.rows || s.picked === s.rows) return "none";
  const r = s.range;
  const allCells = Boolean(r && r.r0 === 0 && r.c0 === 0 && r.r1 === s.rows - 1 && r.c1 === s.cols - 1);
  return allCells || s.picked > 0 ? "rows" : "cells";
}

/** The title's second press asks the page editor (a window event, so PageView needn't load BlockNote) to select every block; detail.title is copied ahead of them. */
export const SELECT_ALL_BLOCKS_EVENT = "pbs:select-all-blocks";
