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
const { collabEditorOptions } = await import("./collab-editor");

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
