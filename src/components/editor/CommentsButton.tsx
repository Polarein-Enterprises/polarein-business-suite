"use client";

/*
 * Opens and closes the page's comments panel (WS-8) from anywhere on the page, e.g. the page header.
 * The panel itself lives in the editor (src/components/page/Editor.tsx), which listens for this event;
 * this file stays free of BlockNote so the header can import it without pulling the editor into SSR.
 */
import { useTranslations } from "next-intl";
import { IconComments } from "@/components/ui/icons";

export const COMMENTS_EVENT = "pbs:toggle-comments";
/** Comment on one block from its drag-handle menu: detail { blockId, label }. The editor opens the panel on it. */
export const COMMENT_BLOCK_EVENT = "pbs:comment-block";
/** Undo in the page editor, e.g. from the page "⋯" menu; the editor runs its own (Yjs) undo. */
export const UNDO_EVENT = "pbs:undo";

/** `bar`: the 44px size of the phone top bar. */
export function CommentsButton({ className, bar }: { className?: string; bar?: boolean }) {
  const t = useTranslations("editor.comments");
  return (
    <button
      type="button"
      aria-label={t("title")}
      title={t("title")}
      className={className ?? (bar ? "inline-grid size-11 shrink-0 place-items-center rounded-sm text-ink-2 transition-colors active:bg-active" : "inline-grid size-8 place-items-center rounded-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink")}
      onClick={() => window.dispatchEvent(new Event(COMMENTS_EVENT))}
    >
      <IconComments size={bar ? 20 : 16} />
    </button>
  );
}
