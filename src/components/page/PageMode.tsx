"use client";

/*
 * PBS-7.x Present (View) / Edit. Every page opens in Edit (per tab, never saved); View makes the editor read-only and hides every
 * editing affordance. People with edit access get an icon switch next to Share (E toggles, Esc goes
 * back to Present; a double-click on content in Present switches to Edit and focuses the spot). One provider per page; editors, table views and headers read it with usePageMode().
 * The provider's wrapper carries data-mode="edit" | "present" | "view" ("view" = no edit access, nothing hidden
 * by CSS); globals.css hides the elements marked data-edit-only (fade, space kept) and the table chrome.
 * Outside a provider (a row peek, a dashboard widget) editing is true, so those follow their own read-only props.
 */
import { useTranslations } from "next-intl";
import { motion, useReducedMotion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconEye, IconPencil } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { isTypingTarget } from "@/lib/typing-target";
import { shouldEditOnDblClick } from "@/lib/dblclick-edit";

type Mode = "present" | "edit";
type Ctx = { mode: Mode; canEdit: boolean; /** Edit mode on and allowed: the only state in which anything may change. */ editing: boolean; setMode: (m: Mode) => void; toggle: () => void };

const PageModeContext = createContext<Ctx>({ mode: "edit", canEdit: true, editing: true, setMode: () => {}, toggle: () => {} });
export const usePageMode = () => useContext(PageModeContext);

export function PageModeProvider({ canEdit, initial = "edit", children }: { canEdit: boolean; initial?: Mode; children: ReactNode }) {
  const [mode, setMode] = useState<Mode>(initial);
  const editing = canEdit && mode === "edit";
  const toggle = useCallback(() => setMode((m) => (m === "edit" ? "present" : "edit")), []);
  useEffect(() => {
    if (!canEdit) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || e.repeat || isTypingTarget(e.target)) return;
      if (document.querySelector("[role=dialog],[role=menu],[role=listbox]")) return; // an open dialog or menu owns the keys
      if (e.key === "e" || e.key === "E") (e.preventDefault(), toggle());
      else if (e.key === "Escape") setMode("present");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, toggle]);
  const onDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!canEdit || mode !== "present" || !shouldEditOnDblClick(t)) return;
      const { clientX: x, clientY: y } = e;
      const title = t.closest<HTMLTextAreaElement>("textarea[aria-label='Page title']");
      const cell = t.closest<HTMLElement>("[data-grid-cell]");
      const sel = window.getSelection(); // the double-click selected a word: put the caret at its end
      const caret = title || cell ? null : sel?.focusNode && sel.rangeCount && document.querySelector("[data-page-body]")?.contains(sel.focusNode) ? { node: sel.focusNode, offset: sel.focusOffset } : caretAt(x, y); // read before the editor changes
      const keep = title ? title.selectionEnd : 0;
      setMode("edit");
      const at = caret ? charPos(caret.node, caret.offset) : null; // text nodes may be replaced when the editor turns editable, so keep block id + characters
      let tries = 0;
      const go = () => {
        if (title) (title.focus(), title.setSelectionRange(keep, keep));
        else if (cell) (cellNow(cell) ?? cell).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: x, clientY: y }));
        else if (at) {
          const ed = document.querySelector<HTMLElement>("[data-page-body] .bn-editor");
          if (ed?.getAttribute("contenteditable") !== "true" && tries++ < 20) return void setTimeout(go, 50); // wait for the editor to turn editable
          ed?.focus();
          const pos = ed && textPos(at.id, at.chars);
          if (pos) window.getSelection()?.collapse(pos.node, pos.offset);
        }
      };
      setTimeout(go, 50);
    },
    [canEdit, mode],
  );
  const value = useMemo(() => ({ mode, canEdit, editing, setMode, toggle }), [mode, canEdit, editing, toggle]);
  return (
    <PageModeContext.Provider value={value}>
      <div data-mode={!canEdit ? "view" : editing ? "edit" : "present"} className="contents" onDoubleClick={onDoubleClick}>
        {children}
      </div>
    </PageModeContext.Provider>
  );
}

/** The same grid cell after the page re-rendered in Edit mode (the element clicked may have been replaced). */
function cellNow(cell: HTMLElement) {
  if (cell.isConnected) return cell;
  const { gridCell, gridOf } = cell.dataset;
  return document.querySelector<HTMLElement>(`[data-grid-cell="${gridCell}"][data-grid-of="${gridOf}"]`);
}

function charPos(node: Node, offset: number): { id: string; chars: number } | null {
  const block = (node instanceof Element ? node : node.parentElement)?.closest("[data-page-body] [data-id]");
  const id = block?.getAttribute("data-id");
  if (!block || !id) return null;
  const r = document.createRange();
  r.selectNodeContents(block);
  r.setEnd(node, offset);
  return { id, chars: r.toString().length };
}

function textPos(id: string, chars: number): { node: Node; offset: number } | null {
  const block = document.querySelector(`[data-page-body] [data-id="${CSS.escape(id)}"]`);
  if (!block) return null;
  const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(), left = chars; n; n = w.nextNode()) {
    const len = n.textContent?.length ?? 0;
    if (left <= len) return { node: n, offset: left };
    left -= len;
  }
  return null;
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null };
  const p = d.caretPositionFromPoint?.(x, y);
  if (p) return { node: p.offsetNode, offset: p.offset };
  const r = d.caretRangeFromPoint?.(x, y);
  return r ? { node: r.startContainer, offset: r.startOffset } : null;
}

/** The icon-only switch: eye (Present) and pencil (Edit), a thumb that springs between them. Nothing for people who can't edit. */
export function PageModeToggle() {
  const { editing, canEdit, toggle } = usePageMode();
  const reduced = useReducedMotion();
  const t = useTranslations("page.mode");
  if (!canEdit) return null;
  const seg = (on: boolean, icon: ReactNode) => (
    <span className={cx("relative grid size-6 place-items-center transition-colors duration-200", on ? "text-ink" : "text-ink-3")}>
      {on ? (
        reduced ? (
          <motion.span aria-hidden className="absolute inset-0 rounded-xs bg-hover shadow-xs" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }} />
        ) : (
          <motion.span aria-hidden layoutId="pbs-mode-thumb" className="absolute inset-0 rounded-xs bg-hover shadow-xs" transition={{ type: "spring", stiffness: 520, damping: 36, mass: 0.8 }} />
        )
      ) : null}
      <motion.span className="relative grid place-items-center" animate={{ scale: on ? 1 : 0.88, rotate: on || reduced ? 0 : -8 }} transition={{ type: "spring", stiffness: 500, damping: 30 }}>
        {icon}
      </motion.span>
    </span>
  );
  return (
    <Tooltip content={editing ? t("view") : t("edit")} shortcut="E">
      <button
        type="button"
        role="switch"
        aria-checked={editing}
        aria-label={t("label")}
        onClick={toggle}
        // Touch: the 30px switch keeps its look; the ::after stretches its hit area to 44px.
        className="flex items-center rounded-sm border border-line p-0.5 transition-colors hover:border-line-strong focus-visible:outline-1 focus-visible:outline-(--accent-mark) pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2"
      >
        {seg(!editing, <IconEye size={15} />)}
        {seg(editing, <IconPencil size={14} />)}
      </button>
    </Tooltip>
  );
}
