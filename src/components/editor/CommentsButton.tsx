"use client";

/*
 * Opens and closes the page's comments panel (WS-8) from anywhere on the page, e.g. the page header.
 * The panel itself lives in the editor (src/components/page/Editor.tsx), which listens for this event;
 * this file stays free of BlockNote so the header can import it without pulling the editor into SSR.
 */
export const COMMENTS_EVENT = "pbs:toggle-comments";
/** Comment on one block from its drag-handle menu: detail { blockId, label }. The editor opens the panel on it. */
export const COMMENT_BLOCK_EVENT = "pbs:comment-block";
/** Undo in the page editor, e.g. from the page "⋯" menu; the editor runs its own (Yjs) undo. */
export const UNDO_EVENT = "pbs:undo";

export function CommentsButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      aria-label="Comments"
      title="Comments"
      className={className ?? "inline-grid size-8 place-items-center rounded-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink"}
      onClick={() => window.dispatchEvent(new Event(COMMENTS_EVENT))}
    >
      <svg width={16} height={16} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3.6 4.4h12.8v9H9.2l-3.6 2.8v-2.8h-2z" />
      </svg>
    </button>
  );
}
