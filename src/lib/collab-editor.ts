import { createExtension, type BlockNoteEditorOptions } from "@blocknote/core";
import { withCollaboration } from "@blocknote/core/yjs";
import { yUndoPluginKey } from "y-prosemirror";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

/** Cursor colours: mid-bright, readable on the dark canvas; BlockNote picks black or white label text. */
const CURSOR_COLORS = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#3e9bff", "#8e4ec6", "#d6409f"];

/** A stable colour per person: same name, same colour, in every tab and on every machine. */
export function cursorColor(key: string) {
  let h = 0;
  for (const c of key) h = (h * 31 + c.codePointAt(0)!) | 0;
  return CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length];
}

/*
 * y-prosemirror's undo plugin destroys its Y.UndoManager when its plugin view is destroyed, but the
 * UndoManager lives in plugin state, which survives. Tiptap's unmount/mount (React StrictMode's double
 * mount, or any remount of BlockNoteView) and any plugin reconfigure destroy and recreate plugin views
 * on the same state, so the editor kept a dead UndoManager: it stopped listening to the doc and dropped
 * itself from trackedOrigins, so nothing was recorded and Mod-Z did nothing. Let the doc own it instead:
 * the UndoManager's own doc.on("destroy") listener still ends it when the page's Y.Doc is destroyed.
 */
const keepUndoAlive = createExtension(({ editor }) => ({
  key: "pbsKeepUndoAlive",
  mount() {
    const um = yUndoPluginKey.getState(editor.prosemirrorState)?.undoManager;
    if (um) um.destroy = () => {};
  },
}));

/**
 * Editor options for a page body bound to a Yjs doc. Use withCollaboration, not a bare
 * CollaborationExtension: it starts the editor on BlockNote's fixed "initialBlockId" paragraph, which
 * y-prosemirror knows not to write. A random-id first paragraph gets written into the still-empty doc
 * before the server's state arrives, ends up as a second top-level blockGroup beside the real one,
 * and the next edit deletes one of them: the whole page (see collab-editor.test.ts).
 * `extra` (schema, uploadFile, …) is spread through withCollaboration, which keeps every other option.
 * Undo (yUndo) only tracks this editor's own edits: remote updates arrive with the provider's origin.
 */
export function collabEditorOptions<O extends Partial<BlockNoteEditorOptions<any, any, any>>>(
  doc: Y.Doc,
  awareness: Awareness | undefined,
  userName: string,
  extra?: O,
) {
  return withCollaboration({
    ...(extra as O),
    extensions: [...(extra?.extensions ?? []), keepUndoAlive()],
    collaboration: { provider: { awareness }, fragment: doc.getXmlFragment("document-store"), user: { name: userName, color: cursorColor(userName) } },
  });
}

/**
 * Opens a page body in the order that keeps it safe (5A offline): this browser's saved copy (y-indexeddb)
 * loads into the doc first, then the provider connects, and `ready` runs on the server's first sync, the
 * earliest an editor may mount. Why the saved copy can't wipe the page: everything in it came through this
 * doc after an earlier server sync (the server's own items plus edits made in an editor that only mounted
 * after that sync), so it holds the server's blockGroup, never one of its own, and merging it is the same
 * as a tab that was offline coming back. Offline, the editor still waits for the server; the saved edits
 * sit in the doc and go up in the first sync. If the saved copy never loads (no IndexedDB, a private
 * window), the provider connects after `waitMs` anyway: a late load is then one more merge.
 * `saved` tells connect whether edits will outlive a reload here. Returns a cleanup that is safe to call
 * before the saved copy has loaded (React's double mount).
 */
export function openPageDoc<P extends { on(event: "synced", fn: () => void): unknown; destroy(): void }>(
  local: { whenSynced: Promise<unknown> },
  connect: (saved: boolean) => P,
  ready: (provider: P) => void,
  waitMs = 1500,
): () => void {
  let provider: P | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loaded = Promise.race([local.whenSynced.then(() => true, () => false), new Promise<boolean>((r) => (timer = setTimeout(r, waitMs, false)))]);
  void loaded.then((saved) => {
    clearTimeout(timer);
    if (closed) return;
    const p = (provider = connect(saved));
    p.on("synced", () => ready(p));
  });
  return () => {
    closed = true;
    clearTimeout(timer);
    provider?.destroy();
  };
}
