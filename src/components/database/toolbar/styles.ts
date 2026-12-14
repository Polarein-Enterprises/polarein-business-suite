/* Shared classes for the table toolbar popovers and menus (DESIGN.md tokens only). */
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";

export const popClass = "pop-in z-50 flex w-72 flex-col gap-3 rounded-md border border-line bg-canvas p-3 text-base";
export const widePopClass = popClass.replace("w-72", "w-[min(36rem,calc(100vw-24px))]");
/** fieldClass without its w-full (cx doesn't merge), so callers set the width. */
const field = fieldClass.replace("w-full ", "");
export const selectClass = cx(field, "border-line-input h-8 min-w-0 px-2 text-base");
export const inputClass = cx(field, "border-line-input h-8 min-w-0 px-2 text-base");
export const itemBase = "flex h-(--row-menu) w-full items-center gap-2 rounded-xs px-2 text-left text-base focus-visible:outline-1 focus-visible:outline-(--accent-mark) disabled:opacity-45";
export const typeItem = `${itemBase} text-ink-2 hover:text-ink focus-visible:text-ink`;
export const dangerItem = `${itemBase} text-danger hover:text-danger-hover`;
export const checkClass = "size-4 accent-[var(--ink)]";

/** Moves item `from` to index `to` (drag lists in the toolbar). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const out = list.slice();
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

const MIME = "text/x-pbs-row-index";
/**
 * Native drag to reorder a toolbar list: spread `row` on the item and `grip` on its handle. The handle
 * also moves with the arrow keys, so reordering works without a pointer.
 */
export function dragList(i: number, count: number, onMove: (from: number, to: number) => void) {
  return {
    row: {
      onDragOver: (e: React.DragEvent) => e.dataTransfer.types.includes(MIME) && e.preventDefault(),
      onDrop: (e: React.DragEvent) => {
        const from = Number(e.dataTransfer.getData(MIME));
        e.preventDefault();
        if (Number.isInteger(from) && from !== i) onMove(from, i);
      },
    },
    grip: {
      draggable: true,
      onDragStart: (e: React.DragEvent<HTMLElement>) => {
        e.dataTransfer.setData(MIME, String(i));
        e.dataTransfer.effectAllowed = "move";
        const row = e.currentTarget.closest("[data-drag-row]");
        if (row) e.dataTransfer.setDragImage(row, 12, 12);
      },
      onKeyDown: (e: React.KeyboardEvent) => {
        const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : -1;
        if (to < 0 || to >= count) return;
        e.preventDefault();
        onMove(i, to);
      },
      "aria-keyshortcuts": "ArrowUp ArrowDown",
    },
  };
}
