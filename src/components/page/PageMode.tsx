"use client";

/*
 * PBS-7.x Present / Edit. Every page opens in Present (per tab, never saved): the editor is read-only and every
 * editing affordance is hidden. People with edit access get an icon switch next to Share (E toggles, Esc goes
 * back to Present). One provider per page; editors, table views and headers read it with usePageMode().
 * The provider's wrapper carries data-mode="edit" | "present" | "view" ("view" = no edit access, nothing hidden
 * by CSS); globals.css hides the elements marked data-edit-only (fade, space kept) and the table chrome.
 * Outside a provider (a row peek, a dashboard widget) editing is true, so those follow their own read-only props.
 */
import { motion, useReducedMotion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconEye, IconPencil } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { isTypingTarget } from "@/lib/typing-target";

type Mode = "present" | "edit";
type Ctx = { mode: Mode; canEdit: boolean; /** Edit mode on and allowed: the only state in which anything may change. */ editing: boolean; setMode: (m: Mode) => void; toggle: () => void };

const PageModeContext = createContext<Ctx>({ mode: "edit", canEdit: true, editing: true, setMode: () => {}, toggle: () => {} });
export const usePageMode = () => useContext(PageModeContext);

export function PageModeProvider({ canEdit, initial = "present", children }: { canEdit: boolean; initial?: Mode; children: ReactNode }) {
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
  const value = useMemo(() => ({ mode, canEdit, editing, setMode, toggle }), [mode, canEdit, editing, toggle]);
  return (
    <PageModeContext.Provider value={value}>
      <div data-mode={!canEdit ? "view" : editing ? "edit" : "present"} className="contents">
        {children}
      </div>
    </PageModeContext.Provider>
  );
}

/** The icon-only switch: eye (Present) and pencil (Edit), a thumb that springs between them. Nothing for people who can't edit. */
export function PageModeToggle() {
  const { editing, canEdit, toggle } = usePageMode();
  const reduced = useReducedMotion();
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
    <Tooltip content={editing ? "Present" : "Edit"} shortcut="E">
      <button
        type="button"
        role="switch"
        aria-checked={editing}
        aria-label="Edit mode"
        onClick={toggle}
        className="flex items-center rounded-sm border border-line p-0.5 transition-colors hover:border-line-strong focus-visible:outline-1 focus-visible:outline-(--accent-mark)"
      >
        {seg(!editing, <IconEye size={15} />)}
        {seg(editing, <IconPencil size={14} />)}
      </button>
    </Tooltip>
  );
}
