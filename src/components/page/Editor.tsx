"use client";

/*
 * Block editor (WS-4, WS-5, WS-7, WS-8, WS-13, WS-14; co-editing WS-16 comes free with Yjs). BlockNote on
 * a Yjs document synced through Hocuspocus; the server stores it in page_docs. There's no save button:
 * every keystroke syncs, and the status line follows the provider (Saved / Saving… / Offline).
 * PBS's own blocks, the @ chips and the comment schema are in src/components/editor/.
 */
import "@blocknote/mantine/style.css";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { filterSuggestionItems } from "@blocknote/core";
import { CommentsExtension, DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/mantine";
import {
  FloatingComposerController,
  FloatingThreadController,
  FormattingToolbar,
  FormattingToolbarController,
  getFormattingToolbarItems,
  SideMenu,
  SideMenuController,
  SuggestionMenuController,
  useCreateBlockNote,
} from "@blocknote/react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { commentSchema, DirectoryContext, pageSchema, type PageEditor } from "@/components/editor/blocks";
import { COMMENTS_EVENT, UNDO_EVENT } from "@/components/editor/CommentsButton";
import { CommentsPanel, composerWithAttach, resolveUsersFrom, threadWithAttach } from "@/components/editor/comments";
import { mentionItems, PbsDragHandleMenu, ProofButton, pbsShortcuts, slashItems, turnIntoItems } from "@/components/editor/menus";
import { PastePrompt, type Pasted } from "@/components/editor/PastePrompt";
import { collabEditorOptions } from "@/lib/collab-editor";
import { bareUrl } from "@/lib/embeds";
import { uploadFile } from "@/lib/upload-client";
import { getEditorDirectory, type EditorDirectory } from "@/server/editor-actions";

type Status = "connecting" | "saved" | "saving" | "offline";

/**
 * One provider per mounted editor, created in the effect so React's dev double-mount can't reuse a destroyed one.
 * conn is only set once the first sync lands: an editor bound to the still-empty doc turns anything
 * typed before then into a second top-level blockGroup, and that wipes the page (collab-editor.ts).
 */
function useProvider(pageId: string) {
  const [conn, setConn] = useState<{ doc: Y.Doc; provider: HocuspocusProvider } | null>(null);
  const [status, setStatus] = useState<Status>("connecting");
  useEffect(() => {
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({ url: process.env.NEXT_PUBLIC_COLLAB_URL ?? "ws://127.0.0.1:1234", name: pageId, document: doc });
    const update = () => {
      const connected = provider.configuration.websocketProvider.status === "connected";
      setStatus(!connected ? (provider.isSynced ? "offline" : "connecting") : provider.hasUnsyncedChanges ? "saving" : "saved");
    };
    provider.on("status", update);
    provider.on("synced", update);
    provider.on("unsyncedChanges", update);
    const conn = { doc, provider };
    provider.on("synced", () => setConn(conn));
    return () => {
      setConn(null);
      provider.destroy();
      doc.destroy();
    };
  }, [pageId]);
  return { conn, status };
}

/** People and pages for @ mentions, comment authors and live page-chip titles; refreshed when the tab regains focus. */
function useDirectory() {
  const [dir, setDir] = useState<EditorDirectory | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => getEditorDirectory().then((d) => live && setDir(d), () => {});
    load();
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
    };
  }, []);
  return dir;
}

const LABEL: Record<Status, string> = { connecting: "Connecting…", saved: "Saved", saving: "Saving…", offline: "Offline. Changes are kept and sync when you're back." };

export default function Editor({ pageId, userName, readOnly = false }: { pageId: string; userName: string; readOnly?: boolean }) {
  const { conn, status } = useProvider(pageId);
  const dir = useDirectory();
  const [commentsOpen, setCommentsOpen] = useState(false);
  useEffect(() => {
    const toggle = () => setCommentsOpen((o) => !o);
    window.addEventListener(COMMENTS_EVENT, toggle);
    return () => window.removeEventListener(COMMENTS_EVENT, toggle);
  }, []);
  return (
    <DirectoryContext.Provider value={dir}>
      <div className="pbs-editor flex flex-col gap-2">
        {conn && dir ? (
          <CollabEditor key={conn.doc.guid} {...conn} dir={dir} userName={userName} pageId={pageId} readOnly={readOnly} commentsOpen={commentsOpen} onCloseComments={() => setCommentsOpen(false)} />
        ) : (
          <div className="h-10" />
        )}
        <p className="flex items-center gap-3 text-xs text-ink-3">
          <span role="status" aria-live="polite">
            {LABEL[status]}
          </span>
          <button type="button" className="hover:text-ink" aria-expanded={commentsOpen} onClick={() => setCommentsOpen((o) => !o)}>
            {commentsOpen ? "Hide comments" : "Comments"}
          </button>
        </p>
      </div>
    </DirectoryContext.Provider>
  );
}

function CollabEditor({
  doc,
  provider,
  dir,
  userName,
  pageId,
  readOnly,
  commentsOpen,
  onCloseComments,
}: {
  readOnly: boolean;
  doc: Y.Doc;
  provider: HocuspocusProvider;
  dir: EditorDirectory;
  userName: string;
  pageId: string;
  commentsOpen: boolean;
  onCloseComments: () => void;
}) {
  const dirRef = useRef(dir);
  dirRef.current = dir;
  const [pasted, setPasted] = useState<Pasted | null>(null);
  const threadStore = useMemo(() => new YjsThreadStore(dir.me.id, doc.getMap("threads"), new DefaultThreadStoreAuth(dir.me.id, "editor")), [doc, dir.me.id]);
  const editor = useCreateBlockNote(
    collabEditorOptions(doc, provider.awareness ?? undefined, userName, {
      schema: pageSchema,
      uploadFile: (file: File) => uploadFile(file, pageId),
      extensions: [CommentsExtension({ threadStore, resolveUsers: resolveUsersFrom(() => dirRef.current), schema: commentSchema }), pbsShortcuts],
      // Paste a bare link: it lands as a link as usual, then we offer to turn it into an embed or bookmark.
      pasteHandler: ({ event, editor, defaultPasteHandler }) => {
        const url = bareUrl(event.clipboardData?.getData("text/plain") ?? "");
        const handled = defaultPasteHandler();
        if (url) setTimeout(() => setPasted({ url, blockId: editor.getTextCursorPosition().block.id }));
        return handled;
      },
    }),
  ) as unknown as PageEditor;
  useEffect(() => {
    const undo = () => editor.undo();
    window.addEventListener(UNDO_EVENT, undo);
    return () => window.removeEventListener(UNDO_EVENT, undo);
  }, [editor]);
  const Composer = useMemo(() => composerWithAttach(pageId), [pageId]);
  const FloatingThread = useMemo(() => threadWithAttach(pageId), [pageId]);

  return (
    <BlockNoteView editor={editor} editable={!readOnly} theme="dark" slashMenu={false} sideMenu={false} formattingToolbar={false} comments={false} onChange={() => pasted && setPasted(null)}>
      <SuggestionMenuController triggerCharacter="/" getItems={async (query) => filterSuggestionItems(slashItems(editor), query)} />
      <SuggestionMenuController triggerCharacter="@" getItems={async (query) => mentionItems(editor, dirRef.current, query)} />
      <SideMenuController sideMenu={(props) => <SideMenu {...props} dragHandleMenu={PbsDragHandleMenu} />} />
      <FormattingToolbarController formattingToolbar={() => <FormattingToolbar>
            {getFormattingToolbarItems(turnIntoItems(editor))}
            <ProofButton />
          </FormattingToolbar>} />
      <FloatingComposerController floatingComposer={Composer} />
      <FloatingThreadController floatingThread={FloatingThread} />
      {pasted ? <PastePrompt editor={editor} pasted={pasted} onDone={() => setPasted(null)} /> : null}
      {commentsOpen ? <CommentsPanel pageId={pageId} onClose={onCloseComments} /> : null}
    </BlockNoteView>
  );
}
