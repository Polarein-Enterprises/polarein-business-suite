"use client";

/*
 * Block editor (WS-4, WS-5, WS-13; co-editing WS-16 comes free with Yjs). BlockNote on a Yjs
 * document synced through Hocuspocus; the server stores it in page_docs. There's no save button:
 * every keystroke syncs, and the status line follows the provider (Saved / Saving… / Offline).
 */
import "@blocknote/mantine/style.css";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import { useEffect, useState } from "react";
import * as Y from "yjs";
import { collabEditorOptions } from "@/lib/collab-editor";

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
      {conn ? <CollabEditor key={conn.doc.guid} {...conn} userName={userName} /> : <div className="h-10" />}
      <p role="status" aria-live="polite" className="text-xs text-ink-3">
        {LABEL[status]}
      </p>
    </div>
  );
}

function CollabEditor({ doc, provider, userName }: { doc: Y.Doc; provider: HocuspocusProvider; userName: string }) {
  const editor = useCreateBlockNote(collabEditorOptions(doc, provider.awareness ?? undefined, userName));
  return <BlockNoteView editor={editor} theme="dark" />;
}
