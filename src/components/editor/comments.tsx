"use client";

/*
 * WS-8 comments, on BlockNote's comments feature (@blocknote/core/comments + @blocknote/react, MPL-2.0;
 * not an xl-* package). Threads live in the page's Yjs doc (YjsThreadStore, map "threads"), so they
 * save with the page body and sync live between co-editors.
 * - Block comments: select text (or "Comment" in a block's drag-handle menu) and the floating composer opens.
 * - Page comments: the side panel's composer; a thread with metadata { page: true } and no mark in the text.
 * Attachments: images and files uploaded with uploadFile, added to the comment as image / file blocks.
 * - Comments on blocks without text (image, table, board, embed, columns): a thread with metadata { blockId },
 *   started from the block's drag-handle "Comment" (COMMENT_BLOCK_EVENT) and listed in the panel.
 * - People at Can comment (7.6) have a read-only collab connection: ServerThreadStore reads the threads from
 *   the doc and writes through the commentOp server action, and their block comments anchor by block id.
 * ponytail: for editors, YjsThreadStore trusts every client that can write the doc (BlockNote's own caveat).
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { CommentEditorSubmitExtension, CommentsExtension, ThreadStoreAuth, type CommentBody, type ThreadData, type ThreadStore } from "@blocknote/core/comments";
import { YjsThreadStoreBase } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/mantine";
import {
  FloatingComposer,
  getReferenceText,
  SuggestionMenuController,
  Thread,
  useBlockNoteEditor,
  useCreateBlockNote,
  useExtensionState,
  useThreads,
} from "@blocknote/react";
import { motion } from "motion/react";
import { useTranslations } from "next-intl";
import { useContext, useEffect, useRef, useState, type ComponentProps } from "react";
import type * as Y from "yjs";
import { useUserLocale } from "@/i18n/user-locale";
import { useMotionTokens } from "@/lib/motion";
import { uploadFile } from "@/lib/upload-client";
import { visitorName } from "@/lib/threads";
import type { EditorDirectory } from "@/server/editor-actions";
import { commentOp, type CommentOp } from "@/server/share-actions";
import { setThreadVisibility } from "@/server/client-comments";
import { ClientShellContext } from "@/components/shell/ClientContext";
import { commentSchema, DirectoryContext } from "./blocks";
import { mentionItems } from "./menus";
import { openSend } from "@/components/share/SendDialog";
import { errorText } from "@/lib/refusal";

/** A monochrome initials avatar as a data URL (BlockNote's comment cards want an image). */
export function avatarFor(name: string) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect x="0.5" y="0.5" width="39" height="39" rx="19.5" fill="black" stroke="#5c5c5c"/><text x="20" y="25" font-family="system-ui,sans-serif" font-size="14" font-weight="600" fill="#eee" text-anchor="middle">${initials.replace(/[<&>]/g, "")}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** `t` is the "editor" area. */
export const resolveUsersFrom = (get: () => EditorDirectory, t: ReturnType<typeof useTranslations>) => async (ids: string[]) =>
  ids.map((id) => {
    const visitor = visitorName(id);
    const name = visitor ? t("comments.visitor", { name: visitor }) : (get().people.find((p) => p.id === id)?.name ?? t("comments.someone"));
    return { id, username: name, avatarUrl: avatarFor(name) };
  });

/** View-only people: they read threads and can't write any. */
export class ReadOnlyAuth extends ThreadStoreAuth {
  canCreateThread = () => false;
  canAddComment = () => false;
  canUpdateComment = () => false;
  canDeleteComment = () => false;
  canDeleteThread = () => false;
  canResolveThread = () => false;
  canUnresolveThread = () => false;
  canAddReaction = () => false;
  canDeleteReaction = () => false;
}

/**
 * Threads for people at Can comment: read live from the page's doc, written by the server as them
 * (commentOp in src/server/share-actions.ts), since their collab connection is read-only.
 * A comment on selected text anchors to its block (addThreadToDocument) instead of adding a text mark.
 */
export class ServerThreadStore extends YjsThreadStoreBase {
  constructor(private readonly pageId: string, threads: Y.Map<any>, auth: ThreadStoreAuth, private readonly send: (pageId: string, op: CommentOp) => Promise<{ ok: true; data: unknown } | { ok: false; error: string }> = commentOp) {
    super(threads, auth);
  }
  private async call(op: CommentOp): Promise<any> {
    const r = await this.send(this.pageId, op);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  }
  async addThreadToDocument({ threadId, editor }: { threadId: string; selection: { head: number; anchor: number }; editor: BlockNoteEditor<any, any, any> }) {
    const block = editor.getSelection()?.blocks[0] ?? editor.getTextCursorPosition().block;
    const text = (editor.getSelectedText() || "").trim().slice(0, 150);
    await this.call({ op: "anchor", threadId, blockId: block.id, quote: text ? `“${text}”` : `this ${block.type}` });
  }
  createThread(o: { initialComment: { body: CommentBody; metadata?: any }; metadata?: any }) {
    return this.call({ op: "createThread", body: o.initialComment.body as unknown[], metadata: o.metadata });
  }
  addComment(o: { comment: { body: CommentBody }; threadId: string }) {
    return this.call({ op: "addComment", threadId: o.threadId, body: o.comment.body as unknown[] });
  }
  async updateComment(o: { comment: { body: CommentBody }; threadId: string; commentId: string }) {
    await this.call({ op: "updateComment", threadId: o.threadId, commentId: o.commentId, body: o.comment.body as unknown[] });
  }
  async deleteComment(o: { threadId: string; commentId: string; softDelete?: boolean }) {
    await this.call({ op: "deleteComment", ...o });
  }
  async deleteThread(o: { threadId: string }) {
    await this.call({ op: "deleteThread", ...o });
  }
  async resolveThread(o: { threadId: string }) {
    await this.call({ op: "resolveThread", ...o });
  }
  async unresolveThread(o: { threadId: string }) {
    await this.call({ op: "unresolveThread", ...o });
  }
  async addReaction(o: { threadId: string; commentId: string; emoji: string }) {
    await this.call({ op: "addReaction", ...o });
  }
  async deleteReaction(o: { threadId: string; commentId: string; emoji: string }) {
    await this.call({ op: "deleteReaction", ...o });
  }
}

/** A block a new panel comment is about; label reads after "On", e.g. “Some text” or this image (stored as metadata.quote). */
export type BlockTarget = { blockId: string; label: string };
const scrollToBlock = (id: string) => document.querySelector(`.bn-block-outer[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });

/** Under blocks that carry block comments: "1 comment" at the right edge, as a style rule per block. */
export function BlockThreadMarks() {
  const tr = useTranslations("editor.comments");
  const threads = useThreads();
  const counts = new Map<string, number>();
  for (const t of threads.values()) {
    const id = t.metadata?.blockId;
    if (typeof id === "string" && /^[\w-]{1,64}$/.test(id) && !t.resolved && !t.deletedAt) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  if (!counts.size) return null;
  const css = [...counts]
    .map(([id, n]) => `.pbs-editor .bn-block-outer[data-id="${id}"] > .bn-block::after { content: ${JSON.stringify(tr("count", { count: n }))}; }`)
    .join("\n");
  const sel = [...counts.keys()].map((id) => `.pbs-editor .bn-block-outer[data-id="${id}"] > .bn-block`).join(",");
  return <style>{`${sel} { position: relative; } ${[...counts.keys()].map((id) => `.pbs-editor .bn-block-outer[data-id="${id}"] > .bn-block::after`).join(",")} { position: absolute; top: 2px; left: 100%; margin-left: 12px; white-space: nowrap; font-size: 12px; color: var(--ink-3); pointer-events: none; }\n${css}`}</style>;
}

/** Uploads a picked file and appends it to a comment editor as an image or file block. */
export function AttachButton({ editor, pageId }: { editor: BlockNoteEditor<any, any, any>; pageId: string }) {
  const t = useTranslations("editor.comments");
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  return (
    <div className="pbs-comment-attach">
      <button type="button" className="max-sm:min-h-11" onClick={() => input.current?.click()} disabled={state.busy}>
        {state.busy ? t("uploading") : t("attach")}
      </button>
      {state.error ? <span role="alert">{state.error}</span> : null}
      <input
        ref={input}
        type="file"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setState({ busy: true });
          try {
            const url = await uploadFile(file, pageId, { ask: true });
            const block = file.type.startsWith("image/") ? { type: "image", props: { url, name: file.name, previewWidth: 240 } } : { type: "file", props: { url, name: file.name } };
            const doc = editor.document;
            editor.insertBlocks([block as never, { type: "paragraph" } as never], doc[doc.length - 1], "after");
            setState({ busy: false });
          } catch (err) {
            setState({ busy: false, error: errorText(err, t("uploadFailed")) });
          }
        }}
      />
    </div>
  );
}

/** A comment editor of our own: the comment schema, uploads, and the @ picker. */
function useCommentEditor(pageId: string, placeholder: string, onSubmit: (editor: BlockNoteEditor<any, any, any>) => Promise<void>) {
  const submit = useRef(onSubmit);
  submit.current = onSubmit;
  return useCreateBlockNote({
    schema: commentSchema,
    trailingBlock: false,
    uploadFile: (file: File) => uploadFile(file, pageId, { ask: true }),
    placeholders: { emptyDocument: placeholder, default: placeholder },
    extensions: [CommentEditorSubmitExtension({ submitOnEnter: true, onSubmit: (ed) => submit.current(ed) })],
  });
}

const isEmptyBody = (ed: BlockNoteEditor<any, any, any>) =>
  ed.document.every((b) => b.type === "paragraph" && (!Array.isArray(b.content) || b.content.length === 0) && !b.children.length);

/** New page-level comment, or one on a target block: composer at the top of the panel. */
function PageComposer({ threadStore, pageId, target, onClearTarget }: { threadStore: ThreadStore; pageId: string; target: BlockTarget | null; onClearTarget: () => void }) {
  const t = useTranslations("editor");
  const loc = useUserLocale();
  const dir = useContext(DirectoryContext)!;
  const isClient = useContext(ClientShellContext); // 7.6: clients can't @ people
  const editor = useCommentEditor(pageId, target ? t("comments.onBlockHint") : t("comments.onPageHint"), async (ed) => {
    if (isEmptyBody(ed)) return;
    await threadStore.createThread({ initialComment: { body: ed.document }, metadata: target ? { blockId: target.blockId, quote: target.label.slice(0, 200) } : { page: true } });
    ed.removeBlocks(ed.document);
    onClearTarget();
  });
  return (
    <div className="pbs-comment-new">
      {target ? (
        <p className="flex items-center gap-2 text-sm text-ink-2">
          <span className="min-w-0 flex-1 truncate">{t("comments.on", { label: target.label })}</span>
          <button type="button" aria-label={t("comments.pageInstead")} className="grid size-6 shrink-0 place-items-center rounded-sm text-ink-3 max-sm:size-11 transition-colors hover:bg-hover hover:text-ink" onClick={onClearTarget}>
            ×
          </button>
        </p>
      ) : null}
      <BlockNoteView editor={editor} theme="dark" sideMenu={false} slashMenu={false} formattingToolbar={false} tableHandles={false} className="pbs-comment-editor">
        <SuggestionMenuController triggerCharacter="@" getItems={async (q) => (isClient ? [] : mentionItems(editor, dir, q, t, loc))} />
      </BlockNoteView>
      <div className="pbs-comment-new-bar">
        <AttachButton editor={editor} pageId={pageId} />
        <button type="button" className="pbs-comment-send max-sm:h-11! max-sm:px-4!" onClick={() => void editor.getExtension(CommentEditorSubmitExtension)?.submit()}>
          {t("comments.submit")}
        </button>
      </div>
    </div>
  );
}

/** One thread in the panel; its reply box is our own editor so replies can carry attachments too. */
/** 7.6 AC-11 (members): the "For client" tag, and the toggle with its confirmation. Clients see neither. */
function ClientVisibility({ thread, pageId, selected }: { thread: ThreadData; pageId: string; selected: boolean }) {
  const t = useTranslations("editor.comments");
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const on = thread.metadata?.client === true;
  if (!selected && !on) return null;
  const apply = async (visible: boolean) => {
    setState({ busy: true });
    const r = await setThreadVisibility(pageId, thread.id, visible);
    setConfirm(false);
    setState(r.ok ? { busy: false } : { busy: false, error: r.error });
  };
  return (
    <div className="pbs-comment-attach flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
      {on ? <span className="rounded-xs bg-hover px-1.5 py-0.5 text-xs text-ink-2">{t("forClient")}</span> : null}
      {selected && !confirm ? (
        <button type="button" className="max-sm:min-h-11" disabled={state.busy} onClick={() => (on ? void apply(false) : setConfirm(true))}>
          {on ? t("hideClient") : t("showClient")}
        </button>
      ) : null}
      {selected && confirm ? (
        <>
          <span className="text-xs text-ink-2">{t("clientWarning")}</span>
          <button type="button" className="max-sm:min-h-11" disabled={state.busy} onClick={() => void apply(true)}>
            {t("show")}
          </button>
          <button type="button" className="max-sm:min-h-11" onClick={() => setConfirm(false)}>
            {t("cancel")}
          </button>
        </>
      ) : null}
      {state.error ? <span role="alert">{state.error}</span> : null}
    </div>
  );
}

function PanelThread({ thread, threadStore, pageId, referenceText, selected, onSelect }: { thread: ThreadData; threadStore: ThreadStore; pageId: string; referenceText: string; selected: boolean; onSelect: () => void }) {
  const t = useTranslations("editor.comments");
  const isClient = useContext(ClientShellContext);
  const reply = useCommentEditor(pageId, t("replyHint"), async (ed) => {
    if (isEmptyBody(ed)) return;
    await threadStore.addComment({ comment: { body: ed.document }, threadId: thread.id });
    ed.removeBlocks(ed.document);
  });
  return (
    <div
      // Phones: BlockNote's own thread buttons (react, resolve, more, save) and reaction chips get 44 px.
      className="pbs-panel-thread max-sm:[&_.bn-comment-actions_button]:min-h-11! max-sm:[&_.bn-comment-actions_button]:min-w-11! max-sm:[&_.bn-badge_label]:min-h-11! max-sm:[&_.bn-badge_label]:min-w-11!"
      onFocus={onSelect}
      onClick={() => {
        onSelect();
        if (typeof thread.metadata?.blockId === "string") scrollToBlock(thread.metadata.blockId);
      }}
    >
      <Thread thread={thread} selected={selected} referenceText={referenceText} newCommentEditor={reply} tabIndex={0} />
      {!isClient && threadStore.auth.canCreateThread() ? <ClientVisibility thread={thread} pageId={pageId} selected={selected} /> : null}
      {selected ? (
        <div className="flex items-center">
          <AttachButton editor={reply} pageId={pageId} />
          {/* Same look as the attach button; opens the Send dialog for this thread. */}
          {isClient ? null : (
            <div className="pbs-comment-attach ml-auto">
              <button type="button" className="max-sm:min-h-11" onClick={(e) => (e.stopPropagation(), openSend({ threadId: thread.id }))}>
                {t("send")}
              </button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Side panel: page comments plus every block thread, open or resolved. Rendered inside BlockNoteView. */
export function CommentsPanel({ pageId, onClose, onCount, target = null, onClearTarget = () => {} }: { pageId: string; onClose: () => void; onCount?: (open: number) => void; target?: BlockTarget | null; onClearTarget?: () => void }) {
  const tr = useTranslations("editor.comments");
  const editor = useBlockNoteEditor<any, any, any>();
  const comments = editor.getExtension(CommentsExtension)!;
  const threads = useThreads();
  const positions = useExtensionState(CommentsExtension, { editor, selector: (s) => s.threadPositions });
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const [selected, setSelected] = useState<string | null>(null);
  const all = [...threads.values()].filter((t) => !t.deletedAt);
  const list = all.filter((t) => t.resolved === (tab === "resolved")).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const count = (resolved: boolean) => all.filter((t) => t.resolved === resolved).length;
  const openN = count(false);
  useEffect(() => onCount?.(openN), [onCount, openN]);
  const m = useMotionTokens();
  // Slides 24 px in from the right on the layout spring and back out in 120 ms (Editor wraps it in AnimatePresence);
  // on phones it is a bottom sheet (globals.css) and rises instead. Reduced motion: fades only. A closing panel ignores the pointer.
  const phone = typeof window !== "undefined" && window.matchMedia("(width < 640px)").matches;
  const away = m.reduced ? { opacity: 0 } : phone ? { opacity: 0, y: 24 } : { opacity: 0, x: 24 };
  return (
    <motion.aside
      className="pbs-comments"
      aria-label={tr("title")}
      initial={away}
      animate={{ opacity: 1, x: 0, y: 0 }}
      exit={{ ...away, pointerEvents: "none", transition: { duration: 0.12, ease: "easeOut" } }}
      transition={m.transition.layout}
    >
      <header>
        <h2>{tr("title")}</h2>
        <div role="tablist" aria-label={tr("show")}>
          {(["open", "resolved"] as const).map((t) => (
            <button key={t} role="tab" type="button" className="max-sm:min-w-11" aria-selected={tab === t} onClick={() => setTab(t)}>
              {t === "open" ? tr("open") : tr("resolved")} <span className="num">{count(t === "resolved")}</span>
            </button>
          ))}
        </div>
        <button type="button" aria-label={tr("close")} className="pbs-comments-close max-sm:size-11!" onClick={onClose}>
          ×
        </button>
      </header>
      {tab === "open" && comments.threadStore.auth.canCreateThread() ? <PageComposer key={target?.blockId ?? "page"} threadStore={comments.threadStore} pageId={pageId} target={target} onClearTarget={onClearTarget} /> : null}
      <div className="pbs-comments-list">
        {list.length ? null : <p className="pbs-comments-empty">{tab === "open" ? tr("noOpen") : tr("noResolved")}</p>}
        {list.map((t) => {
          const pos = positions.get(t.id);
          const block = typeof t.metadata?.blockId === "string" ? editor.getBlock(t.metadata.blockId) : undefined;
          const ref = t.metadata?.page
            ? tr("onThisPage")
            : pos
              ? tr("onText", { text: getReferenceText(editor, pos) })
              : t.metadata?.blockId
                ? block
                  ? t.metadata.quote
                    ? tr("on", { label: String(t.metadata.quote) })
                    : tr("onType", { type: block.type })
                  : tr("onRemovedBlock")
                : tr("onRemovedText");
          return <PanelThread key={t.id} thread={t} threadStore={comments.threadStore} pageId={pageId} referenceText={ref} selected={selected === t.id} onSelect={() => setSelected(t.id)} />;
        })}
      </div>
    </motion.aside>
  );
}

/** BlockNote's floating composer (new block comment) with an attach button under it. */
export const composerWithAttach = (pageId: string) =>
  function ComposerWithAttach(props: ComponentProps<typeof FloatingComposer>) {
    return (
      <div className="pbs-floating-comment">
        <FloatingComposer {...props} />
        <AttachButton editor={props.newCommentEditor} pageId={pageId} />
      </div>
    );
  };

/** BlockNote's floating thread (click a highlighted comment) with an attach button for the reply. */
export const threadWithAttach = (pageId: string) =>
  function ThreadWithAttach(props: ComponentProps<typeof Thread>) {
    return (
      <div className="pbs-floating-comment">
        <Thread {...props} />
        {props.newCommentEditor ? <AttachButton editor={props.newCommentEditor} pageId={pageId} /> : null}
      </div>
    );
  };
