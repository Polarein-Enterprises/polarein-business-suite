"use client";

/*
 * Block editor (WS-4, WS-5, WS-13; co-editing WS-16 comes free with Yjs). BlockNote on a Yjs
 * document synced through Hocuspocus; the server stores it in page_docs. There's no save button:
 * every keystroke syncs, and the status line follows the provider (Saved / Saving… / Offline).
 */
import "@blocknote/mantine/style.css";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { BlockNoteSchema, defaultBlockSpecs, filterSuggestionItems, insertOrUpdateBlockForSlashMenu } from "@blocknote/core";
import { BlockNoteView } from "@blocknote/mantine";
import { getDefaultReactSlashMenuItems, SuggestionMenuController, useCreateBlockNote, type DefaultReactSuggestionItem } from "@blocknote/react";
import { useEffect, useState } from "react";
import * as Y from "yjs";
import { collabEditorOptions } from "@/lib/collab-editor";
import { uploadFile } from "@/lib/upload-client";
import { boardBlock } from "./Board";

const schema = BlockNoteSchema.create({ blockSpecs: { ...defaultBlockSpecs, board: boardBlock() } });
type PageEditor = typeof schema.BlockNoteEditor;

const BoardIcon = (
  <svg width={18} height={18} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="2.8" y="3.8" width="14.4" height="12.4" rx="1" />
    <path d="M5.6 6.6h4v3.2h-4zM11.6 11.4h3M5.6 13.2h3.6" />
  </svg>
);

/** BlockNote's slash items with "Board" added at the end of the Media group. */
function slashItems(editor: PageEditor): DefaultReactSuggestionItem[] {
  const items = getDefaultReactSlashMenuItems(editor);
  const board: DefaultReactSuggestionItem = {
    title: "Board",
    subtext: "Free-position images, files and text",
    aliases: ["board", "canvas", "freeform", "whiteboard"],
    group: "Media",
    icon: BoardIcon,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "board" }),
  };
  items.splice(items.findLastIndex((i) => i.group === "Media") + 1 || items.length, 0, board);
  return items;
}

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

const LABEL: Record<Status, string> = { connecting: "Connecting…", saved: "Saved", saving: "Saving…", offline: "Offline. Changes are kept and sync when you're back." };

export default function Editor({ pageId, userName }: { pageId: string; userName: string }) {
  const { conn, status } = useProvider(pageId);
  return (
    <div className="pbs-editor flex flex-col gap-2">
      {conn ? <CollabEditor key={conn.doc.guid} {...conn} userName={userName} pageId={pageId} /> : <div className="h-10" />}
      <p role="status" aria-live="polite" className="text-xs text-ink-3">
        {LABEL[status]}
      </p>
    </div>
  );
}

function CollabEditor({ doc, provider, userName, pageId }: { doc: Y.Doc; provider: HocuspocusProvider; userName: string; pageId: string }) {
  const editor = useCreateBlockNote(collabEditorOptions(doc, provider.awareness ?? undefined, userName, { schema, uploadFile: (file: File) => uploadFile(file, pageId) }));
  return (
    <BlockNoteView editor={editor} theme="dark" slashMenu={false}>
      <SuggestionMenuController triggerCharacter="/" getItems={async (query) => filterSuggestionItems(slashItems(editor), query)} />
    </BlockNoteView>
  );
}
