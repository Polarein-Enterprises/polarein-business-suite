"use client";

/*
 * Block editor (WS-4, WS-5, WS-7, WS-8, WS-13, WS-14; co-editing WS-16 comes free with Yjs). BlockNote on
 * a Yjs document synced through Hocuspocus; the server stores it in page_docs. There's no save button:
 * every keystroke syncs, and the status line follows the provider (Saved / Saving… / Offline).
 * PBS's own blocks, the @ chips and the comment schema are in src/components/editor/.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import "@blocknote/mantine/style.css";
import { registerLivePage } from "@/lib/live-page";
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
import { useSearchParams } from "next/navigation";
import { AnimatePresence } from "motion/react";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { commentSchema, DirectoryContext, pageSchema, type PageEditor } from "@/components/editor/blocks";
import { COMMENT_BLOCK_EVENT, COMMENTS_EVENT, UNDO_EVENT } from "@/components/editor/CommentsButton";
import { BlockThreadMarks, CommentsPanel, composerWithAttach, ReadOnlyAuth, resolveUsersFrom, ServerThreadStore, threadWithAttach, type BlockTarget } from "@/components/editor/comments";
import { PlainGridBars } from "@/components/editor/PlainGridBars";
import { isTypingTarget } from "@/lib/typing-target";
import { SELECT_ALL_BLOCKS_EVENT } from "@/lib/select-all";
import { mentionItems, PbsDragHandleMenu, ProofButton, pbsShortcuts, selectAllBlocks, slashItems, turnIntoDatabase, turnIntoItems } from "@/components/editor/menus";
import { MobileToolbar, useCoarsePointer } from "@/components/editor/MobileToolbar";
import { PastePrompt, type Pasted } from "@/components/editor/PastePrompt";
import { HostPageContext } from "@/components/editor/components/ComponentBlock";
import { ComponentGallery, type GalleryEditor } from "@/components/editor/components/Gallery";
import { atLeast, type Level } from "@/lib/access";
import { collabEditorOptions, openPageDoc } from "@/lib/collab-editor";
import { deleteOfflineStore, fetchCollabToken, migrateLegacyOfflineDoc, offlineDocName, shouldClearOfflineCopy } from "@/lib/offline-cleanup";
import { OfflineUserContext } from "@/components/page/OfflineUser";
import { bareUrl } from "@/lib/embeds";
import { parseSyncedRef } from "@/lib/synced-blocks";
import { uploadFile } from "@/lib/upload-client";
import { getEditorDirectory, type EditorDirectory } from "@/server/editor-actions";
import { collabToken } from "@/server/share-actions";
import { SESSION_ENDED } from "@/lib/session-end";
import { clientCollabToken, clientCommentOp, type ClientCommentOp } from "@/server/client-comments";
import { ClientShellContext } from "@/components/shell/ClientContext";
import { withReckon } from "@/modules/reckon/slash"; // Reckon: src/modules/reckon/README.md
import { clientDocName } from "@/lib/client-doc";
import { EditorSkeleton, SkeletonGroup } from "@/components/ui/Skeleton";

type Status = "connecting" | "saved" | "saving" | "offline" | "offlineTab" | "denied" | "retrying";

/**
 * One provider per mounted editor, created in the effect so React's dev double-mount can't reuse a destroyed one.
 * conn is only set once the first sync lands: an editor bound to the still-empty doc turns anything
 * typed before then into a second top-level blockGroup, and that wipes the page (collab-editor.ts).
 * 5A offline: y-indexeddb keeps a copy of the doc in this browser, loaded before the provider connects
 * (openPageDoc says why that order is safe), so edits made offline survive a reload and sync on reconnect.
 */
function useProvider(pageId: string) {
  const userId = useContext(OfflineUserContext) ?? "anon";
  const isClient = useContext(ClientShellContext); // 7.6: a client opens their own derived copy, kept in no offline store (an older copy would merge with a newer one)
  const [conn, setConn] = useState<{ doc: Y.Doc; provider: HocuspocusProvider } | null>(null);
  const [status, setStatus] = useState<Status>("connecting");
  useEffect(() => {
    const doc = new Y.Doc();
    // H2: one copy per person, so View as never opens (or deletes) someone else's. doc.destroy() closes it.
    const local = isClient ? null : new IndexeddbPersistence(offlineDocName(userId, pageId), doc);
    const loaded = (local ? local.whenSynced : Promise.resolve()).then(() =>
      migrateLegacyOfflineDoc(pageId, {
        list: async () => (typeof indexedDB.databases === "function" ? (await indexedDB.databases()).map((d) => d.name ?? "") : []),
        load: async (name) => {
          const legacy = new IndexeddbPersistence(name, doc);
          await legacy.whenSynced;
          return { close: () => void legacy.destroy() };
        },
        remove: deleteOfflineStore,
      }),
    );
    const close = openPageDoc(
      { whenSynced: loaded },
      (saved) => {
        // The token (7.6) carries my level; collab makes view and comment connections read-only. Asked for on every
        // (re)connect, so it can stay short-lived. H1: only an explicit denial is a denial; any other failure (a 500,
        // a timeout, a server action gone after a deploy) keeps the offline copy and retries with backoff.
        let failure: "denied" | "error" | "rejected" | null = null;
        let retries = 0;
        const provider: HocuspocusProvider = new HocuspocusProvider({
          url: collabUrl(),
          name: isClient ? clientDocName(pageId, userId) : pageId,
          document: doc,
          token: async () => {
            const got = await fetchCollabToken(() => (isClient ? clientCollabToken(pageId) : collabToken(pageId)));
            failure = got.kind === "token" ? null : got.kind;
            if (got.kind === "token") return got.token;
            throw got.kind === "denied" ? new Error("denied") : got.error; // the provider reports it as authenticationFailed
          },
          onAuthenticated: () => {
            failure = null;
            retries = 0;
          },
          // R33-2: the server closed this document because the sign-in ended. Ask again: a renewed sign-in carries on at
          // once; signed out keeps the offline copy and keeps trying.
          onClose: ({ event }) => {
            if (event.reason === SESSION_ENDED) setTimeout(() => void provider.authenticate(), 1000);
          },
          onAuthenticationFailed: () => {
            if (failure === "error") {
              setStatus("retrying");
              setTimeout(() => void provider.authenticate(), Math.min(30_000, 1000 * 2 ** retries++));
              return;
            }
            setStatus("denied");
            const denied = failure === "denied";
            failure ??= "rejected"; // collab refused a token we got: not an explicit denial, so the copy stays
            if (denied && shouldClearOfflineCopy({ denied: true, unsynced: provider.hasUnsyncedChanges })) void local?.clearData();
          },
        });
        let synced = false; // provider.isSynced drops on every disconnect; once synced, losing the socket is "offline"
        const update = () => {
          if (failure) return; // keep "denied" or "retrying" until a token works
          const connected = provider.configuration.websocketProvider.status === "connected";
          setStatus(!connected ? (synced ? (saved ? "offline" : "offlineTab") : "connecting") : provider.hasUnsyncedChanges ? "saving" : "saved");
        };
        provider.on("status", update);
        provider.on("synced", () => ((synced = true), update()));
        provider.on("unsyncedChanges", update);
        return provider;
      },
      (provider) => setConn((c) => (c?.provider === provider ? c : { doc, provider })),
    );
    return () => {
      setConn(null);
      close();
      doc.destroy();
    };
  }, [pageId, userId, isClient]);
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

/**
 * `level` is my access (src/lib/access.ts): below edit the editor is read-only, and at comment my comments go
 * through the server (ServerThreadStore). `commentsOnly` hosts just the comments panel (a table's comments).
 * `description` is a database page's body under its title: no status line, and no way to insert another database.
 */
// Right-click on a block's drag handle opens its block menu, as a click does (Notion); the rest of the editor keeps the browser's menu.
const PbsSideMenu = (props: React.ComponentProps<typeof SideMenu>) => (
  <div
    className="contents"
    onContextMenu={(e) => {
      const handle = (e.target as HTMLElement).closest<HTMLElement>('[draggable="true"]');
      if (!handle) return;
      e.preventDefault();
      handle.click();
    }}
  >
    <SideMenu {...props} dragHandleMenu={PbsDragHandleMenu} />
  </div>
);

export type InlineComments = { onClose: () => void; onCount?: (open: number) => void };
export default function Editor({ pageId, userName, readOnly = false, level = "edit", commentsOnly: commentsOnlyProp = false, embedded: embeddedProp = false, description = false, onEditor, inline }: { pageId: string; userName: string; readOnly?: boolean; level?: Level; commentsOnly?: boolean; embedded?: boolean; description?: boolean; onEditor?: (editor: GalleryEditor | null) => void; /** A table row's comment popup: only the comments panel, open, inside the host's popover. */ inline?: InlineComments }) {
  const t = useTranslations("page.editor");
  const commentsOnly = commentsOnlyProp || !!inline;
  const embedded = embeddedProp || !!inline;
  const { conn, status } = useProvider(pageId);
  useEffect(() => (embedded || commentsOnly || !conn ? undefined : registerLivePage(pageId, conn.provider)), [conn, pageId, embedded, commentsOnly]);
  const dir = useDirectory();
  const [commentsOpen, setCommentsOpen] = useState(!!inline);
  // ?comments opens the panel (a table row's comment link).
  const wantsComments = useSearchParams().has("comments");
  useEffect(() => {
    if (wantsComments && !embedded) setCommentsOpen(true);
  }, [wantsComments, embedded]);
  const [target, setTarget] = useState<BlockTarget | null>(null);
  useEffect(() => {
    if (embedded) return;
    const toggle = () => setCommentsOpen((o) => !o);
    const onBlock = (e: Event) => {
      setTarget((e as CustomEvent<BlockTarget>).detail);
      setCommentsOpen(true);
    };
    window.addEventListener(COMMENTS_EVENT, toggle);
    window.addEventListener(COMMENT_BLOCK_EVENT, onBlock);
    return () => {
      window.removeEventListener(COMMENTS_EVENT, toggle);
      window.removeEventListener(COMMENT_BLOCK_EVENT, onBlock);
    };
  }, [embedded]);
  // People at Can comment have no side menu (the editor is read-only): a "Comment" button follows the hovered block.
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ blockId: string; label: string; top: number } | null>(null);
  const trackHover = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>(".bn-block-outer[data-id]");
    if (!el || !wrap.current) return;
    const text = el.querySelector(".bn-inline-content")?.textContent?.trim();
    const type = el.querySelector("[data-content-type]")?.getAttribute("data-content-type") ?? "block";
    setHover({ blockId: el.dataset.id!, label: text ? `“${text.slice(0, 60)}”` : `this ${type}`, top: el.getBoundingClientRect().top - wrap.current.getBoundingClientRect().top });
  };
  const hoverComment = level === "comment" && !commentsOnly;
  // The live editor, for the + Component gallery in the status line (page components, docs/components-catalogue.md).
  const [galleryEditor, setGalleryEditor] = useState<GalleryEditor | null>(null);
  // Stable: CollabEditor re-announces its editor whenever this changes, and the announcement sets state here (a render loop otherwise).
  const announce = useCallback(
    (ed: GalleryEditor | null) => {
      setGalleryEditor(ed);
      onEditor?.(ed);
    },
    [onEditor],
  );
  return (
    <DirectoryContext.Provider value={dir}>
      <HostPageContext.Provider value={pageId}>
      <div ref={wrap} data-tour={embedded || description ? undefined : "editor"} className={inline ? "pbs-editor pbs-comments-inline relative flex flex-col gap-2" : "pbs-editor relative flex flex-col gap-2"} onMouseOver={hoverComment ? trackHover : undefined}>
        {conn && dir ? (
          <CollabEditor
            key={conn.doc.guid}
            {...conn}
            dir={dir}
            userName={userName}
            pageId={pageId}
            readOnly={readOnly || !atLeast(level, "edit")}
            level={level}
            commentsOnly={commentsOnly}
            description={description}
            commentsOpen={commentsOpen}
            onCloseComments={() => (inline ? inline.onClose() : setCommentsOpen(false))}
            onCount={inline?.onCount}
            target={target}
            onClearTarget={() => setTarget(null)}
            onEditor={announce}
            embedded={embedded}
          />
        ) : (
          <SkeletonGroup>
            <EditorSkeleton />
          </SkeletonGroup>
        )}
        {hoverComment && hover ? (
          <button
            type="button"
            style={{ top: hover.top }}
            className="absolute -right-2 translate-x-full rounded-sm px-1.5 py-0.5 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            onClick={() => {
              setTarget({ blockId: hover.blockId, label: hover.label });
              setCommentsOpen(true);
            }}
          >
            {t("comment")}
          </button>
        ) : null}
        <p className={commentsOnly || embedded || description ? "hidden" : "flex items-center gap-2 text-xs text-ink-3"}>
          <span role="status" aria-live="polite">
            {status === "saved" && !atLeast(level, "edit") ? (level === "comment" ? t("canComment") : t("viewOnly")) : t(`status.${status}`)}
          </span>
          <button type="button" className="rounded-xs px-1.5 py-0.5 transition-colors hover:bg-hover hover:text-ink" aria-expanded={commentsOpen} onClick={() => setCommentsOpen((o) => !o)}>
            {commentsOpen ? t("hideComments") : t("comments")}
          </button>
          {galleryEditor && !readOnly && atLeast(level, "edit") ? <ComponentGallery editor={galleryEditor} /> : null}
        </p>
      </div>
      </HostPageContext.Provider>
    </DirectoryContext.Provider>
  );
}

export function CollabEditor({
  doc,
  provider,
  dir,
  userName,
  pageId,
  readOnly,
  level,
  commentsOnly,
  description,
  commentsOpen,
  onCloseComments,
  onCount,
  target,
  onClearTarget,
  onEditor,
  embedded = false,
}: {
  onEditor: (editor: GalleryEditor | null) => void;
  readOnly: boolean;
  level: Level;
  commentsOnly: boolean;
  description: boolean;
  embedded?: boolean;
  target: BlockTarget | null;
  onClearTarget: () => void;
  doc: Y.Doc;
  provider: HocuspocusProvider;
  dir: EditorDirectory;
  userName: string;
  pageId: string;
  commentsOpen: boolean;
  onCloseComments: () => void;
  onCount?: (open: number) => void;
}) {
  const t = useTranslations("editor");
  const tc = useTranslations("labels.component");
  const tReckon = useTranslations("reckon");
  const loc = useUserLocale();
  const dirRef = useRef(dir);
  dirRef.current = dir;
  const isClient = useContext(ClientShellContext);
  const [pasted, setPasted] = useState<Pasted | null>(null);
  const threadStore = useMemo(() => {
    const threads = doc.getMap<any>("threads");
    if (atLeast(level, "edit")) return new YjsThreadStore(dir.me.id, threads, new DefaultThreadStoreAuth(dir.me.id, "editor"));
    if (level === "comment") return new ServerThreadStore(pageId, threads, new DefaultThreadStoreAuth(dir.me.id, "comment"), isClient ? (id, o) => clientCommentOp(id, o as ClientCommentOp) : undefined);
    return new YjsThreadStore(dir.me.id, threads, new ReadOnlyAuth());
  }, [doc, dir.me.id, level, pageId, isClient]);
  const editor = useCreateBlockNote(
    collabEditorOptions(doc, provider.awareness ?? undefined, userName, {
      schema: pageSchema,
      uploadFile: (file: File) => uploadFile(file, pageId, { ask: true }),
      extensions: [CommentsExtension({ threadStore, resolveUsers: resolveUsersFrom(() => dirRef.current, t), schema: commentSchema }), pbsShortcuts()],
      // Paste a bare link: it lands as a link as usual, then we offer to turn it into an embed or bookmark.
      pasteHandler: ({ event, editor, defaultPasteHandler }) => {
        const text = event.clipboardData?.getData("text/plain") ?? "";
        // "Copy & sync" (blocks/synced.tsx) put "#pbs-synced:<id>" on the clipboard: paste it as a synced block.
        const syncedId = /^\s*#pbs-synced:/.test(text) ? parseSyncedRef(text) : null;
        if (syncedId) {
          const at = editor.getTextCursorPosition().block;
          const block = { type: "synced", props: { syncedId } } as never;
          if (at.type === "paragraph" && Array.isArray(at.content) && !at.content.length) editor.replaceBlocks([at], [block]);
          else editor.insertBlocks([block], at, "after");
          return true;
        }
        const url = bareUrl(text);
        // Every table is a database: a table in pasted markdown or HTML lands as BlockNote's plain grid, then becomes one.
        const grids = new Set<string>();
        editor.forEachBlock((b) => (b.type === "table" && grids.add(b.id), true));
        const handled = defaultPasteHandler();
        if (!description) setTimeout(() => {
          const fresh: { id: string; content?: unknown }[] = [];
          editor.forEachBlock((b) => (b.type === "table" && !grids.has(b.id) && fresh.push(b), true));
          for (const b of fresh) turnIntoDatabase(editor as unknown as PageEditor, b);
        });
        if (url) setTimeout(() => setPasted({ url, blockId: editor.getTextCursorPosition().block.id }));
        return handled;
      },
    }),
  ) as unknown as PageEditor;
  useEffect(() => {
    if (embedded) return;
    const undo = () => editor.undo();
    window.addEventListener(UNDO_EVENT, undo);
    return () => window.removeEventListener(UNDO_EVENT, undo);
  }, [editor, embedded]);
  // Select all from outside the editor's text: the title's second Cmd/Ctrl+A (its title then leads a copy), or Cmd/Ctrl+A with focus on the page body.
  useEffect(() => {
    if (embedded || commentsOnly) return;
    let title: string | null = null;
    const allSelected = () => {
      const picked = editor.getSelection()?.blocks ?? [];
      const ids: string[] = [];
      editor.forEachBlock((b) => (ids.push(b.id), true));
      return picked.length > 0 && picked.some((b) => b.id === ids[0]) && picked.some((b) => b.id === ids[ids.length - 1]);
    };
    const onSelectAll = (e: Event) => {
      if (selectAllBlocks(editor)) title = (e as CustomEvent<{ title?: string }>).detail?.title ?? null;
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "a" || e.defaultPrevented || isTypingTarget(e.target)) return;
      const t = e.target as HTMLElement;
      if (t !== document.body && !t.closest?.("[data-page-body]")) return;
      if (t.closest?.("[data-grid]") || document.querySelector("[role=dialog], [role=menu]")) return;
      e.preventDefault();
      selectAllBlocks(editor);
    };
    // Copy with the title selected too: the title goes first, as a line of text and a heading.
    const onCopy = (e: ClipboardEvent) => {
      if (!title || !e.clipboardData || !allSelected()) return (title = null);
      const cd = e.clipboardData;
      cd.setData("text/plain", `${title}\n\n${cd.getData("text/plain")}`);
      cd.setData("text/html", `<h1>${title.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}</h1>${cd.getData("text/html")}`);
    };
    window.addEventListener(SELECT_ALL_BLOCKS_EVENT, onSelectAll);
    window.addEventListener("keydown", onKey);
    document.addEventListener("copy", onCopy);
    return () => {
      window.removeEventListener(SELECT_ALL_BLOCKS_EVENT, onSelectAll);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("copy", onCopy);
    };
  }, [editor, embedded, commentsOnly]);
  useEffect(() => {
    onEditor(editor as unknown as GalleryEditor);
    return () => onEditor(null);
  }, [editor, onEditor]);
  // Stable component types: an inline arrow is a new type on every render, and would remount (close) an open block menu or toolbar when the page changes.
  const Toolbar = useMemo(() => function PbsToolbar() {
    const t = useTranslations("editor");
    return (
      <FormattingToolbar>
        {getFormattingToolbarItems(turnIntoItems(editor, t))}
        <ProofButton />
      </FormattingToolbar>
    );
  }, [editor]);
  // Touch screens: the bottom editing toolbar carries the selection toolbar's actions, so the floating one (wider than a phone) stays off there.
  const coarse = useCoarsePointer();
  const Composer = useMemo(() => composerWithAttach(pageId), [pageId]);
  const FloatingThread = useMemo(() => threadWithAttach(pageId), [pageId]);

  return (
    <BlockNoteView
      editor={editor}
      editable={!readOnly}
      theme="dark"
      slashMenu={false}
      sideMenu={false}
      formattingToolbar={false}
      comments={false}
      className={commentsOnly ? "[&>.bn-editor]:hidden" : undefined}
      onChange={() => pasted && setPasted(null)}
    >
      <BlockThreadMarks />
      <PlainGridBars />
      <SuggestionMenuController triggerCharacter="/" getItems={async (query) => {
          // BlockNote ranks in menu order, so "graph" put Paragraph (it contains "graph") above Graph: titles that start with the query go first.
          const q = query.trim().toLowerCase();
          const hits = filterSuggestionItems(withReckon(slashItems(editor, { noDatabase: description, pageId }, t, tc), editor, tReckon, { ownTable: description ? pageId : null, isClient }), query);
          if (!q) return hits;
          // The English title counts too, so typing it ranks the same in every language.
          const starts = (i: (typeof hits)[number]) => i.title.toLowerCase().startsWith(q) || !!i.en?.toLowerCase().startsWith(q);
          const ranked = [...hits.filter(starts), ...hits.filter((i) => !starts(i))];
          // Keep each group contiguous (the menu keys groups by name; split groups warn about duplicate keys).
          const order = [...new Set(ranked.map((i) => i.group))];
          return ranked.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
        }} />
      <SuggestionMenuController triggerCharacter="@" getItems={async (query) => mentionItems(editor, dirRef.current, query, t, loc)} />
      <SideMenuController sideMenu={PbsSideMenu} />
      {coarse ? (readOnly ? null : <MobileToolbar panel={!embedded} />) : <FormattingToolbarController formattingToolbar={Toolbar} />}
      <FloatingComposerController floatingComposer={Composer} />
      <FloatingThreadController floatingThread={FloatingThread} />
      {pasted ? <PastePrompt editor={editor} pasted={pasted} onDone={() => setPasted(null)} /> : null}
      <AnimatePresence>{commentsOpen ? <CommentsPanel key="comments" pageId={pageId} onClose={onCloseComments} onCount={onCount} target={target} onClearTarget={onClearTarget} /> : null}</AnimatePresence>
    </BlockNoteView>
  );
}

// Opened from another device (http://<lan-ip>:3100), a loopback collab URL would point at that device, so swap in the page's host.
function collabUrl() {
  const u = new URL(process.env.NEXT_PUBLIC_COLLAB_URL ?? "ws://127.0.0.1:1234");
  const host = window.location.hostname;
  if (/^(127\.0\.0\.1|localhost)$/.test(u.hostname) && !/^(127\.0\.0\.1|localhost)$/.test(host)) u.hostname = host;
  return u.toString();
}
