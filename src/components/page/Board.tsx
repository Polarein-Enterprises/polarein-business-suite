"use client";

/*
 * Board block: a bordered area inside a page where images, files and text sit at free positions, with
 * smart guides (src/lib/board-snap.ts) while dragging or resizing. The page around it stays a normal
 * flowing document; the board's contents live in two block props, so they sync over Yjs and save like
 * every other block.
 *
 * ponytail: all items are one JSON prop, so two people changing the same board at the same instant is
 * last-writer-wins on the whole prop (commit() re-reads the latest items first, so it's only a true
 * race that loses a change). Move items into a Y.Map per item if that ever matters.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { IconDocument } from "@/components/ui/icons";
import { snapLines, snapMove, snapResize, type Corner, type Lines, type Rect, type Size } from "@/lib/board-snap";
import { uuid } from "@/lib/uuid";

export type BoardItem = { id: string; kind: "image" | "file" | "text"; x: number; y: number; w: number; h: number; url?: string; name?: string; text?: string };

const MIN = 16; // smallest item side, px
const MIN_HEIGHT = 120;
const NONE: Lines = { x: [], y: [] };
const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];

// Same-origin paths and http(s) only: a co-editor's JSON can't put a javascript: URL into an href or src.
const safeUrl = (u: unknown) => (typeof u === "string" && /^(\/(?!\/)|https?:\/\/)/i.test(u) ? u : undefined);
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

export function parseItems(json: string): BoardItem[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((i) => i && typeof i.id === "string" && ["image", "file", "text"].includes(i.kind))
    .map((i) => ({ id: i.id, kind: i.kind, x: num(i.x, 0), y: num(i.y, 0), w: Math.max(MIN, num(i.w, 160)), h: Math.max(MIN, num(i.h, 40)), url: safeUrl(i.url), name: str(i.name), text: str(i.text) }));
}

const clampXY = (r: Rect, b: Size) => ({ x: Math.max(0, Math.min(r.x, b.w - r.w)), y: Math.max(0, Math.min(r.y, b.h - r.h)) });
const inside = (r: Rect, b: Size) => r.x > -0.01 && r.y > -0.01 && r.x + r.w < b.w + 0.01 && r.y + r.h < b.h + 0.01 && r.w >= MIN && r.h >= MIN;
function bounds(rs: Rect[]): Rect {
  const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y };
}
const label = (i: BoardItem) =>
  i.kind === "image" ? `Image ${i.name ?? ""}`.trim() : i.kind === "file" ? `File ${i.name ?? ""}. Press Enter to open.` : `Text: ${i.text || "empty"}. Press Enter to edit.`;
const openUrl = (url?: string) => url && window.open(url, "_blank", "noopener");

// `last` keeps the latest drag result: pointerup can arrive before React renders the last move.
type Drag =
  | { kind: "move"; px: number; py: number; start: BoardItem[]; ids: string[]; moved: boolean; last?: BoardItem[] }
  | { kind: "resize"; px: number; py: number; start: BoardItem[]; ids: string[]; corner: Corner; last?: BoardItem[] }
  | { kind: "height"; py: number; start: number; min: number; last?: number };

type BoardBlock = { id: string; props: { items: string; height: number } };
type BoardEditor = {
  getBlock(id: string): BoardBlock | undefined;
  updateBlock(id: string, update: { props: Partial<BoardBlock["props"]> }): unknown;
  uploadFile?: (file: File, blockId?: string) => Promise<string | Record<string, any>>;
};

function Board({ block, editor }: { block: BoardBlock; editor: BoardEditor }) {
  const saved = useMemo(() => parseItems(block.props.items), [block.props.items]);
  const [draft, setDraft] = useState<BoardItem[] | null>(null); // local while dragging; props on pointerup
  const [draftHeight, setDraftHeight] = useState<number | null>(null);
  const [guides, setGuides] = useState<Lines>(NONE);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const drag = useRef<Drag | null>(null);
  const refocus = useRef<string | null>(null);
  const items = draft ?? saved;
  const height = draftHeight ?? block.props.height;
  const width = () => area.current?.clientWidth ?? 600;

  /** Writes the board's props through the editor, starting from the latest items (a co-editor's or an upload's). */
  function commit(change: (items: BoardItem[]) => BoardItem[], newHeight?: (h: number) => number) {
    const cur = editor.getBlock(block.id);
    if (!cur) return;
    const props: Partial<BoardBlock["props"]> = { items: JSON.stringify(change(parseItems(cur.props.items))) };
    if (newHeight) props.height = Math.round(newHeight(cur.props.height));
    editor.updateBlock(block.id, { props });
  }

  /** Adds an item centred on `at` (board coordinates), or cascading from the top left; grows the board to fit. */
  function place(p: Omit<BoardItem, "id" | "x" | "y">, at?: { x: number; y: number }) {
    const id = uuid();
    const w = Math.min(p.w, width());
    let pos = { x: 0, y: 0 };
    commit(
      (list) => {
        const raw = at ? { x: at.x - w / 2, y: at.y - p.h / 2 } : { x: 24 + (list.length % 8) * 16, y: 24 + (list.length % 8) * 16 };
        pos = clampXY({ ...raw, w, h: p.h }, { w: width(), h: Infinity });
        return [...list, { ...p, id, w, ...pos }];
      },
      (h) => Math.max(h, pos.y + p.h + 16),
    );
    setSelected([id]);
    return id;
  }

  async function addFiles(files: File[], at?: { x: number; y: number }) {
    setError(null);
    for (const [n, file] of files.entries()) {
      setUploading((c) => c + 1);
      try {
        if (!editor.uploadFile) throw new Error("Uploads aren't available here.");
        const isImage = file.type.startsWith("image/");
        const dims = isImage ? await createImageBitmap(file).then((b) => { const d = { w: b.width, h: b.height }; b.close(); return d; }, () => ({ w: 200, h: 150 })) : null;
        const url = safeUrl(await editor.uploadFile(file, block.id));
        if (!url) throw new Error("Couldn't upload the file. Try again.");
        const s = dims ? Math.min(1, 240 / dims.w, 240 / dims.h) : 1;
        const size = dims ? { w: Math.max(MIN, Math.round(dims.w * s)), h: Math.max(MIN, Math.round(dims.h * s)) } : { w: 200, h: 40 };
        place({ kind: dims ? "image" : "file", ...size, url, name: file.name }, at && { x: at.x + n * 16, y: at.y + n * 16 });
      } catch (e) {
        setError(e instanceof Error ? e.message : "Couldn't upload the file.");
      } finally {
        setUploading((c) => c - 1);
      }
    }
  }

  function addText() {
    setEditing(place({ kind: "text", w: 200, h: 40, text: "" }));
  }

  function finishEdit(id: string, el: HTMLTextAreaElement) {
    const text = el.value, need = el.scrollHeight;
    let bottom = 0;
    commit(
      (list) => list.map((i) => (i.id === id ? ((bottom = i.y + Math.max(i.h, need)), { ...i, text, h: Math.max(i.h, need) }) : i)),
      (h) => Math.max(h, bottom),
    );
    setEditing(null);
    if (refocus.current === id) requestAnimationFrame(() => area.current?.querySelector<HTMLElement>(`[data-item="${id}"]`)?.focus());
    refocus.current = null;
  }

  function begin(e: PointerEvent<HTMLElement>, d: Drag) {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = d;
  }

  function onItemPointerDown(e: PointerEvent<HTMLElement>, it: BoardItem) {
    if (e.button !== 0) return;
    const ids = e.shiftKey ? (selected.includes(it.id) ? selected.filter((s) => s !== it.id) : [...selected, it.id]) : selected.includes(it.id) ? selected : [it.id];
    setSelected(ids);
    if (ids.includes(it.id)) begin(e, { kind: "move", px: e.clientX, py: e.clientY, start: items, ids, moved: false });
  }

  function onPointerMove(e: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    if (d.kind === "height") return setDraftHeight((d.last = Math.max(d.min, Math.round(d.start + e.clientY - d.py))));
    const dx = e.clientX - d.px, dy = e.clientY - d.py;
    const board = { w: width(), h: height };
    const lines = snapLines(d.start.filter((i) => !d.ids.includes(i.id)), board);
    if (d.kind === "move") {
      if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return; // a click, not a drag
      d.moved = true;
      const box = bounds(d.start.filter((i) => d.ids.includes(i.id)));
      let r: Rect = { ...box, ...clampXY({ ...box, x: box.x + dx, y: box.y + dy }, board) };
      let g = NONE;
      if (!e.altKey) ({ rect: r, guides: g } = snapMove(r, lines));
      r = { ...r, ...clampXY(r, board) };
      const ox = r.x - box.x, oy = r.y - box.y;
      setDraft((d.last = d.start.map((i) => (d.ids.includes(i.id) ? { ...i, x: i.x + ox, y: i.y + oy } : i))));
      return setGuides(g);
    }
    const s = d.start.find((i) => i.id === d.ids[0])!;
    const east = d.corner.endsWith("e"), south = d.corner.startsWith("s");
    let w = east ? s.w + dx : s.w - dx, h = south ? s.h + dy : s.h - dy;
    const aspect = s.kind === "image" ? s.w / s.h : undefined;
    if (aspect) {
      const k = Math.abs(w / s.w - 1) > Math.abs(h / s.h - 1) ? w / s.w : h / s.h; // the axis dragged further leads
      w = s.w * k;
      h = s.h * k;
    }
    let r: Rect = { x: east ? s.x : s.x + s.w - w, y: south ? s.y : s.y + s.h - h, w, h };
    let g = NONE;
    if (!e.altKey) ({ rect: r, guides: g } = snapResize(r, d.corner, lines, aspect));
    if (!inside(r, board)) return; // stop at the board's edges and the minimum size
    setDraft((d.last = d.start.map((i) => (i.id === s.id ? { ...i, ...r } : i))));
    setGuides(g);
  }

  function onPointerUp() {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    setGuides(NONE);
    if (d.kind === "height") {
      const h = d.last;
      if (h !== undefined) commit((l) => l, () => h);
      return setDraftHeight(null);
    }
    if (d.last) {
      const moved = new Map(d.last.filter((i) => d.ids.includes(i.id)).map((i) => [i.id, i]));
      commit((list) => list.map((i) => moved.has(i.id) ? { ...i, ...(({ x, y, w, h }) => ({ x, y, w, h }))(moved.get(i.id)!) } : i));
    }
    setDraft(null);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (editing || !selected.length) return;
    const step = e.shiftKey ? 10 : 1;
    const delta = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[e.key];
    if (delta) {
      e.preventDefault();
      const board = { w: width(), h: height };
      commit((list) => list.map((i) => (selected.includes(i.id) ? { ...i, ...clampXY({ ...i, x: i.x + delta[0], y: i.y + delta[1] }, board) } : i)));
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      commit((list) => list.filter((i) => !selected.includes(i.id)));
      setSelected([]);
      area.current?.focus();
    } else if (e.key === "Escape") setSelected([]);
  }

  const files = (list: FileList | null | undefined) => [...(list ?? [])];
  const single = selected.length === 1 && !editing;
  const W = area.current?.clientWidth ?? 0;

  return (
    <div
      className="pbs-board"
      contentEditable={false}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setSelected([])}
    >
      <div className="pbs-board-bar">
        <button type="button" onClick={addText}>Text</button>
        <button type="button" onClick={() => imageInput.current?.click()}>Image</button>
        <button type="button" onClick={() => fileInput.current?.click()}>File</button>
        <span role="status" className="pbs-board-status">
          {uploading ? "Uploading…" : error}
        </span>
        <input ref={imageInput} type="file" accept="image/*" multiple hidden onChange={(e) => (addFiles(files(e.target.files)), (e.target.value = ""))} />
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => (addFiles(files(e.target.files)), (e.target.value = ""))} />
      </div>
      <div
        ref={area}
        role="group"
        aria-label={`Board with ${items.length} ${items.length === 1 ? "item" : "items"}. Drop or paste files here. Arrow keys move the selected items; Delete removes them.`}
        tabIndex={0}
        className="pbs-board-area"
        style={{ height }}
        onPointerDown={(e) => e.target === e.currentTarget && setSelected([])}
        onKeyDown={onKeyDown}
        onPaste={(e) => {
          const images = files(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
          if (!images.length || editing) return;
          e.preventDefault();
          addFiles(images);
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={(e) => {
          const dropped = files(e.dataTransfer.files);
          if (!dropped.length) return;
          e.preventDefault();
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          addFiles(dropped, { x: e.clientX - r.left + e.currentTarget.scrollLeft, y: e.clientY - r.top + e.currentTarget.scrollTop });
        }}
      >
        {items.map((it) => {
          const sel = selected.includes(it.id);
          return (
            <div key={it.id} className="pbs-board-item" data-kind={it.kind} data-selected={sel || undefined} style={{ left: it.x, top: it.y, width: it.w, height: it.h }}>
              {editing === it.id ? (
                <textarea
                  autoFocus
                  aria-label="Text"
                  defaultValue={it.text}
                  onBlur={(e) => finishEdit(it.id, e.currentTarget)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") (refocus.current = it.id), e.currentTarget.blur();
                  }}
                />
              ) : (
                <button
                  type="button"
                  data-item={it.id}
                  aria-label={label(it)}
                  aria-pressed={sel}
                  onPointerDown={(e) => onItemPointerDown(e, it)}
                  onFocus={(e) => !sel && e.currentTarget.matches(":focus-visible") && setSelected([it.id])}
                  onDoubleClick={() => (it.kind === "text" ? setEditing(it.id) : it.kind === "file" && openUrl(it.url))}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    if (it.kind === "text") setEditing(it.id);
                    else if (it.kind === "file") openUrl(it.url);
                  }}
                >
                  {it.kind === "image" ? (
                    <img src={it.url} alt="" draggable={false} />
                  ) : it.kind === "file" ? (
                    <span className="pbs-board-file">
                      <IconDocument />
                      <span>{it.name || "File"}</span>
                    </span>
                  ) : (
                    <span className="pbs-board-text" data-empty={!it.text || undefined}>
                      {it.text || "Empty text"}
                    </span>
                  )}
                </button>
              )}
              {sel && single
                ? CORNERS.map((c) => (
                    <span key={c} aria-hidden className="pbs-board-handle" data-corner={c} onPointerDown={(e) => e.button === 0 && begin(e, { kind: "resize", px: e.clientX, py: e.clientY, start: items, ids: [it.id], corner: c })} />
                  ))
                : null}
            </div>
          );
        })}
        {guides.x.map((x) => (
          <span key={`x${x}`} aria-hidden className="pbs-board-guide" style={{ left: Math.min(x, W - 1), top: 0, bottom: 0, width: 1 }} />
        ))}
        {guides.y.map((y) => (
          <span key={`y${y}`} aria-hidden className="pbs-board-guide" style={{ top: Math.min(y, height - 1), left: 0, right: 0, height: 1 }} />
        ))}
      </div>
      <span
        aria-hidden
        className="pbs-board-resize"
        onPointerDown={(e) => e.button === 0 && begin(e, { kind: "height", py: e.clientY, start: height, min: Math.max(MIN_HEIGHT, ...items.map((i) => i.y + i.h)) })}
      />
    </div>
  );
}

export const boardBlock = createReactBlockSpec(
  { type: "board", propSchema: { items: { default: "[]" }, height: { default: 360 } }, content: "none" },
  {
    // Not selectable: BlockNote then keeps ProseMirror out of every event inside the board (keys, paste, drop).
    meta: { selectable: false },
    render: ({ block, editor }) => <Board block={block} editor={editor as unknown as BoardEditor} />,
    toExternalHTML: ({ block }) => (
      <div>
        {parseItems(block.props.items).map((i) =>
          i.kind === "image" ? <img key={i.id} src={i.url} alt={i.name ?? ""} /> : i.kind === "file" ? <a key={i.id} href={i.url}>{i.name}</a> : <p key={i.id}>{i.text}</p>,
        )}
      </div>
    ),
  },
);
