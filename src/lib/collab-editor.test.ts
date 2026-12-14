/*
 * Reproduces the Vareeka page wipe: a client binds the editor to an empty Yjs doc, something
 * dispatches before the server's state arrives, then the server state lands.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { getDocument } from "@blocknote/server-util/dom";

const win = getDocument().defaultView!;
Object.assign(globalThis, { window: win, document: win.document });
for (const k of ["Node", "HTMLElement", "Element", "DOMParser", "MutationObserver", "getComputedStyle", "Text"] as const) (globalThis as any)[k] ??= (win as any)[k];
const { BlockNoteEditor } = await import("@blocknote/core");
const { ServerBlockNoteEditor } = await import("@blocknote/server-util");
const Y = await import("yjs");
const { collabEditorOptions, cursorColor, openPageDoc } = await import("./collab-editor");

test("an editor touched before the first sync writes nothing that can collide with the server's doc", async () => {
  const server = ServerBlockNoteEditor.create();
  const table = { type: "table" as const, content: { type: "tableContent" as const, rows: [{ cells: ["a", "b"] }, { cells: ["c", "d"] }] } };
  const serverState = Y.encodeStateAsUpdate(server.blocksToYDoc([{ type: "paragraph", content: "hi" }, table], "document-store"));

  const doc = new Y.Doc();
  doc.clientID = 2 ** 32 - 1; // sorts after the server's items, the order that threw "Position … out of range"
  const editor = BlockNoteEditor.create(collabEditorOptions(doc, undefined, "test"));
  editor.mount(document.body.appendChild(document.createElement("div")));
  const view = (editor as any).prosemirrorView;
  view.dispatch(view.state.tr.setMeta("focus", true)); // any transaction, no typing
  assert.equal(Y.encodeStateVector(doc).length, 1, "nothing written before sync");

  Y.applyUpdate(doc, serverState);
  assert.equal(doc.getXmlFragment("document-store").length, 1, "one top-level blockGroup");
  assert.deepEqual(editor.document.map((b) => b.type).slice(0, 2), ["paragraph", "table"]);
  editor.unmount();
});

test("typing then undo restores the text, after a remount, and never undoes a remote edit", () => {
  // Both editors start from the server's state, as they do in the app (they mount after the first sync).
  const serverState = Y.encodeStateAsUpdate(ServerBlockNoteEditor.create().blocksToYDoc([{ type: "paragraph", content: "a" }], "document-store"));
  const open = (name: string) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, serverState);
    const editor = BlockNoteEditor.create(collabEditorOptions(doc, undefined, name));
    const el = document.body.appendChild(document.createElement("div"));
    editor.mount(el);
    editor.unmount(); // React StrictMode mounts, unmounts and mounts again: this used to kill the UndoManager
    editor.mount(el);
    editor.setTextCursorPosition(editor.document[0], "end");
    const text = () => (editor.document[0].content as { text: string }[]).map((c) => c.text).join("");
    return { doc, editor, text };
  };
  const me = open("me");
  me.editor.insertInlineContent("b");
  assert.equal(me.text(), "ab");
  me.editor.undo();
  assert.equal(me.text(), "a", "undo removes what was typed");
  me.editor.redo();
  assert.equal(me.text(), "ab", "redo brings it back");

  // Someone else types; their edit reaches my doc as a Yjs update with the provider's origin.
  const them = open("them");
  Y.applyUpdate(them.doc, Y.encodeStateAsUpdate(me.doc));
  them.editor.setTextCursorPosition(them.editor.document[0], "end");
  them.editor.insertInlineContent("c");
  Y.applyUpdate(me.doc, Y.encodeStateAsUpdate(them.doc, Y.encodeStateVector(me.doc)), "provider");
  assert.equal(me.text(), "abc");
  me.editor.undo();
  assert.equal(me.text(), "ac", "undo takes back only my own typing");
  them.editor.unmount();
  me.editor.unmount();
});

test("cursor colours are stable per person and differ between people", () => {
  assert.equal(cursorColor("Aman Raj"), cursorColor("Aman Raj"));
  assert.match(cursorColor("Aman Raj"), /^#[0-9a-f]{6}$/i); // BlockNote falls back to orange otherwise
  const names = ["Aman Raj", "Ambika Sharma", "Arnav Vats", "Chaitanya Yadav", "Madhav Agarwal", "Rohit Kansal"];
  assert.ok(new Set(names.map(cursorColor)).size >= 4, "a team gets several colours, not one grey");
});

type Ed = ReturnType<typeof BlockNoteEditor.create>;

test("offline copy: the saved copy loads, then the server syncs, then the editor mounts; nothing is lost, doubled or wiped", async () => {
  const server = new Y.Doc();
  Y.applyUpdate(server, Y.encodeStateAsUpdate(ServerBlockNoteEditor.create().blocksToYDoc([{ type: "paragraph", content: "hi" }], "document-store")));
  const text = (editor: Ed) => editor.document.map((b: { content?: unknown }) => (b.content as { text: string }[]).map((c) => c.text).join(""));
  /** One page open: a stand-in for y-indexeddb (every doc update goes into `store`) and for the provider. */
  const open = async (store: Uint8Array[], online: boolean) => {
    const doc = new Y.Doc();
    const order: string[] = [];
    const local = {
      whenSynced: Promise.resolve().then(() => {
        store.push(Y.encodeStateAsUpdate(doc)); // what y-indexeddb writes first: an empty doc's state on a first visit
        store.forEach((u) => Y.applyUpdate(doc, u, "idb"));
        doc.on("update", (u: Uint8Array) => store.push(u));
        order.push("local");
      }),
    };
    let editor: Ed | undefined;
    let destroyed = false;
    const fake = { synced: () => {}, on: (_: "synced", fn: () => void) => void (fake.synced = fn), destroy: () => void (destroyed = true) };
    const sync = () => {
      Y.applyUpdate(server, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server)));
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(doc)), "provider");
      fake.synced();
    };
    const close = openPageDoc(
      local,
      () => {
        order.push("connect");
        return fake;
      },
      () => {
        order.push("mount");
        editor = BlockNoteEditor.create(collabEditorOptions(doc, undefined, "me"));
        editor.mount(document.body.appendChild(document.createElement("div")));
      },
    );
    await local.whenSynced;
    await new Promise((r) => setTimeout(r));
    assert.equal(editor, undefined, "no editor before the server sync, online or not");
    if (online) sync();
    return { doc, editor: () => editor!, order, sync, close, destroyed: () => destroyed };
  };

  // First visit: nothing saved yet. The empty local copy writes nothing over the server's page.
  const store: Uint8Array[] = [];
  const first = await open(store, true);
  assert.deepEqual(first.order, ["local", "connect", "mount"]);
  assert.equal(first.doc.getXmlFragment("document-store").length, 1, "one top-level blockGroup");
  assert.deepEqual(text(first.editor()), ["hi"]);
  // Offline: type, then close the tab. The edit is only in the saved copy.
  first.editor().setTextCursorPosition(first.editor().document[0], "end");
  first.editor().insertInlineContent(" there");
  first.editor().unmount();
  first.close();
  first.doc.destroy();
  // Meanwhile someone else edits the page on the server.
  const other = BlockNoteEditor.create(collabEditorOptions(server, undefined, "them"));
  other.mount(document.body.appendChild(document.createElement("div")));
  other.insertBlocks([{ type: "paragraph", content: "theirs" }], other.document[0], "after");
  other.unmount();

  // Reload while offline: the saved copy loads but nothing mounts until the server answers.
  const second = await open(store, false);
  assert.deepEqual(second.order, ["local", "connect"]);
  second.sync(); // back online
  assert.deepEqual(second.order, ["local", "connect", "mount"]);
  assert.equal(second.doc.getXmlFragment("document-store").length, 1, "still one top-level blockGroup");
  assert.deepEqual(text(second.editor()).slice(0, 2), ["hi there", "theirs"], "the offline edit is kept and merged with the remote one");
  const onServer = ServerBlockNoteEditor.create().yDocToBlocks(server, "document-store");
  assert.deepEqual(onServer.map((b) => (b.content as { text: string }[]).map((c) => c.text).join("")).slice(0, 2), ["hi there", "theirs"], "and it reached the server");

  // Undo still works on an editor opened from a saved copy, and only takes back my own typing.
  second.editor().setTextCursorPosition(second.editor().document[0], "end");
  second.editor().insertInlineContent("!");
  second.editor().undo();
  assert.equal(text(second.editor())[0], "hi there");
  second.editor().unmount();
  second.close();
  assert.ok(second.destroyed(), "cleanup destroys the provider");
});

test("offline copy: closing before the saved copy loads never connects", async () => {
  let connected = false;
  let load!: () => void;
  const close = openPageDoc({ whenSynced: new Promise<void>((r) => (load = r)) }, () => ((connected = true), { on: () => {}, destroy: () => {} }), () => {});
  close(); // React's double mount: the first effect is cleaned up at once
  load();
  await new Promise((r) => setTimeout(r));
  assert.equal(connected, false);
});

test("offline copy: no IndexedDB (the saved copy never loads) still connects after the wait", async () => {
  let saved: boolean | undefined;
  openPageDoc({ whenSynced: new Promise(() => {}) }, (s) => ((saved = s), { on: () => {}, destroy: () => {} }), () => {}, 5);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(saved, false);
});
