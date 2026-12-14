"use client";

/*
 * Columns (WS-4, 4A): a column list holds 2–5 columns side by side, each column any blocks. BlockNote core
 * layout blocks (MPL), not @blocknote/xl-multi-column (GPL). Drag the line between two columns to resize
 * them: each column keeps a `width` ratio (its flex-grow), saved in the page so it survives a reload.
 */
import { createBlockSpec, type BlockNoteEditor } from "@blocknote/core";

export const MIN_COLUMNS = 2;
export const MAX_COLUMNS = 5;
/** A column is never dragged narrower than this. */
const MIN_PX = 80;

/** How many columns to make when n are asked for: 2 to 5. */
export const columnCount = (n: number) => Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.round(n) || MIN_COLUMNS));

/**
 * New width ratios for two neighbouring columns after their divider moves dx pixels. The pair keeps its
 * share of the row (sum of ratios); each side stays at least MIN_PX wide.
 */
export function resizePair(left: { ratio: number; px: number }, right: { ratio: number; px: number }, dx: number): [number, number] {
  const px = left.px + right.px;
  const l = Math.min(px - MIN_PX, Math.max(MIN_PX, left.px + dx));
  const total = left.ratio + right.ratio;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return [round((total * l) / px), round((total * (px - l)) / px)];
}

const div = (className: string) => {
  const el = document.createElement("div");
  el.className = className;
  return el;
};

export const columnListBlock = createBlockSpec(
  { type: "columnList", propSchema: {}, content: "none", layoutOnly: true, children: { allow: ["column"], min: MIN_COLUMNS } },
  {
    renderFrame: () => {
      const dom = div("pbs-columns");
      return { dom, slot: dom };
    },
  },
);

export const columnBlock = createBlockSpec(
  { type: "column", propSchema: { width: { default: 1 } }, content: "none", layoutOnly: true, placeable: "namedOnly" },
  {
    // The frame is chrome (the resize handle) around a slot that holds the column's blocks.
    renderFrame: (block, editor) => {
      const dom = div("pbs-column");
      const handle = div("pbs-column-resize");
      const slot = div("pbs-column-slot");
      handle.contentEditable = "false";
      handle.setAttribute("aria-hidden", "true");
      dom.append(handle, slot);
      let id = block.id as string;
      const setWidth = (w: number) => (dom.style.flexGrow = String(w > 0 ? w : 1));
      setWidth(block.props.width);

      handle.addEventListener("pointerdown", (e) => {
        const left = dom.previousElementSibling as HTMLElement | null;
        if (!editor.isEditable || !left || e.button !== 0) return;
        e.preventDefault();
        const list = editor.getParentBlock(id);
        const i = list?.children.findIndex((c) => c.id === id) ?? -1;
        const prev = i > 0 ? list!.children[i - 1] : undefined;
        if (!prev) return;
        const start = { left: { ratio: Number(prev.props.width) || 1, px: left.getBoundingClientRect().width }, right: { ratio: Number(block.props.width) || 1, px: dom.getBoundingClientRect().width } };
        let next: [number, number] = [start.left.ratio, start.right.ratio];
        handle.setPointerCapture(e.pointerId);
        dom.parentElement?.classList.add("pbs-columns-resizing");
        const move = (ev: PointerEvent) => {
          next = resizePair(start.left, start.right, ev.clientX - e.clientX);
          left.style.flexGrow = String(next[0]); // live preview; the frame's own style isn't document content
          setWidth(next[1]);
        };
        const up = () => {
          handle.removeEventListener("pointermove", move);
          dom.parentElement?.classList.remove("pbs-columns-resizing");
          if (next[0] === start.left.ratio && next[1] === start.right.ratio) return;
          editor.transact(() => {
            editor.updateBlock(prev.id, { props: { width: next[0] } } as never);
            editor.updateBlock(id, { props: { width: next[1] } } as never);
          });
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", up, { once: true });
        handle.addEventListener("pointercancel", up, { once: true });
      });

      return {
        dom,
        slot,
        update: (b) => {
          id = b.id;
          block = b;
          setWidth(b.props.width);
          return true;
        },
      };
    },
  },
);

/** "/N columns": N empty columns after the cursor's block, replacing it when it's an empty paragraph. */
export function insertColumns(editor: BlockNoteEditor<any, any, any>, n: number) {
  const cur = editor.getTextCursorPosition().block;
  const empty = Array.isArray(cur.content) && cur.content.length === 0 && cur.type === "paragraph";
  const [list] = editor.insertBlocks(
    [{ type: "columnList", children: Array.from({ length: columnCount(n) }, () => ({ type: "column", children: [{ type: "paragraph" }] })) }] as never,
    cur,
    "after",
  );
  if (empty) editor.removeBlocks([cur]);
  const first = list.children[0]?.children[0];
  if (first) editor.setTextCursorPosition(first, "start");
}
