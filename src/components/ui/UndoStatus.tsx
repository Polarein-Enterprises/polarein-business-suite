"use client";

/* A status line that offers Undo for about 5 s ("Removed Ann from Polyvion · Undo"). */
import { useTranslations } from "next-intl";
import { useEffect, useState, type CSSProperties } from "react";
import { cx } from "./cx";

/** `ms` and `at` are set by useUndo: how long it shows, and when it was shown (restarts the toast's time-left bar). */
export type Undoable = { text: string; undo?: () => void; ms?: number; at?: number } | null;

export function useUndo(ms = 5000) {
  const [status, setStatus] = useState<Undoable>(null);
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), ms);
    return () => clearTimeout(t);
  }, [status, ms]);
  return { status, show: (text: string, undo?: () => void) => setStatus({ text, undo, ms, at: Date.now() }) };
}

/**
 * `toast` pins it to the bottom of the screen with a hairline, for actions whose source may be off screen.
 * Motion as Reckon: a toast rises on the toast spring (`toast-in`), an inline line enters like a row (`enter`);
 * both fade out over 150 ms, so the last text is kept until the fade ends. A toast shows a time-left bar.
 */
export function UndoStatus({ status, toast = false, className }: { status: Undoable; toast?: boolean; className?: string }) {
  const t = useTranslations("common.undoStatus");
  const [shown, setShown] = useState(status);
  if (status && status !== shown) setShown(status);
  const open = !!status;
  return (
    <p
      role="status"
      aria-live="polite"
      data-state={open ? "open" : "closed"}
      onAnimationEnd={(e) => {
        if (!status && e.animationName === "reckon-fade-out") setShown(null);
      }}
      className={cx(
        "flex items-center gap-3 text-sm",
        toast ? "fixed bottom-6 left-1/2 z-50 -translate-x-1/2 text-tooltip-ink" : "text-ink-2",
        toast && shown && "toast-in min-h-9 overflow-hidden rounded-md bg-tooltip px-3 py-1.5 font-medium shadow-lg",
        !toast && shown && (open ? "enter" : "pointer-events-none animate-[reckon-fade-out_150ms_ease-out_forwards]"),
        className,
      )}
    >
      {shown?.text}
      {shown?.undo ? (
        <button type="button" onClick={shown.undo} tabIndex={open ? undefined : -1} className={cx("font-semibold underline decoration-1 underline-offset-4", toast ? "text-tooltip-ink" : "text-ink")}>
          {t("undo")}
        </button>
      ) : null}
      {toast && open && shown?.ms ? <span key={shown.at} aria-hidden className="toast-timer" style={{ "--toast-ms": `${shown.ms}ms` } as CSSProperties} /> : null}
    </p>
  );
}
