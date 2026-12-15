/**
 * Column resize without React: while dragging, one rAF write per frame updates the <col>, the table width and
 * the sticky offsets of later frozen cells, so the browser does layout and nothing re-renders. The width is
 * committed once on pointerup (the caller's onEnd). Also: keyboard steps and double-click auto-fit.
 */
export const MIN_COL = 60;
export const MAX_COL = 900;
const clamp = (w: number) => Math.max(MIN_COL, Math.min(MAX_COL, Math.round(w)));

/** Index of the <col> for a header cell (gutter is col 0, so cellIndex lines up). */
const colOf = (table: HTMLTableElement, th: HTMLElement) => table.querySelectorAll("colgroup > col")[(th as HTMLTableCellElement).cellIndex] as HTMLElement | undefined;

function apply(table: HTMLTableElement, th: HTMLElement, w: number, w0: number, t0: number, sticky: [HTMLElement, number][]) {
  const col = colOf(table, th);
  if (col) col.style.width = `${w}px`;
  table.style.width = `${t0 + w - w0}px`;
  const i = (th as HTMLTableCellElement).cellIndex;
  for (const [el, left] of sticky) if ((el as HTMLTableCellElement).cellIndex > i) el.style.left = `${left + w - w0}px`;
}

const stickyAfter = (table: HTMLTableElement, th: HTMLElement) => {
  const i = (th as HTMLTableCellElement).cellIndex;
  const out: [HTMLElement, number][] = [];
  table.querySelectorAll<HTMLElement>("th,td").forEach((el) => {
    if ((el as HTMLTableCellElement).cellIndex > i && el.style.position === "sticky" && el.style.left) out.push([el, parseFloat(el.style.left)]);
  });
  return out;
};

export function startColumnResize(e: React.PointerEvent, table: HTMLTableElement, onEnd: (w: number) => void) {
  const handle = e.currentTarget as HTMLElement;
  const th = handle.closest("th") as HTMLElement;
  const w0 = th.getBoundingClientRect().width; // the only layout read
  const t0 = table.getBoundingClientRect().width;
  const x0 = e.clientX;
  const sticky = stickyAfter(table, th);
  const wrap = table.parentElement!;
  const box = wrap.getBoundingClientRect();
  const guide = document.createElement("div");
  guide.style.cssText = `position:fixed;top:${box.top}px;height:${box.height}px;left:0;width:2px;margin-left:-1px;background:var(--accent);pointer-events:none;z-index:60;will-change:transform`;
  document.body.append(guide);
  document.body.style.cursor = "col-resize";
  document.body.style.userSelect = "none";
  table.style.willChange = "width";
  try {
    handle.setPointerCapture(e.pointerId);
  } catch {}
  let cur = w0;
  let cx = e.clientX;
  let raf = 0;
  const frame = () => {
    raf = 0;
    cur = clamp(w0 + cx - x0);
    apply(table, th, cur, w0, t0, sticky);
    guide.style.transform = `translateX(${th.getBoundingClientRect().right}px)`;
  };
  const move = (ev: PointerEvent) => {
    cx = ev.clientX;
    raf ||= requestAnimationFrame(frame);
  };
  const end = (ev: PointerEvent) => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", end);
    handle.removeEventListener("pointercancel", end);
    cancelAnimationFrame(raf);
    if (handle.hasPointerCapture?.(ev.pointerId)) handle.releasePointerCapture(ev.pointerId);
    guide.remove();
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    table.style.willChange = "";
    const final = ev.type === "pointercancel" ? w0 : clamp(w0 + ev.clientX - x0);
    apply(table, th, final, w0, t0, sticky); // React won't touch the DOM if the committed width equals its prop
    onEnd(final);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

/** Widest rendered content in the column (first 200 rows), plus cell padding. */
export function fitWidth(table: HTMLTableElement, th: HTMLElement) {
  const i = (th as HTMLTableCellElement).cellIndex;
  let max = 0;
  const rows = table.tBodies.length ? [...table.tBodies].flatMap((b) => [...b.rows]).slice(0, 200) : [];
  for (const r of rows) {
    const cell = r.cells[i];
    if (!cell) continue;
    max = Math.max(max, cell.scrollWidth, ...[...cell.querySelectorAll<HTMLElement>("*")].map((c) => c.scrollWidth + c.offsetLeft - cell.offsetLeft));
  }
  return clamp(max + 16);
}
