/* The blocks appendToDoc writes must read back as real BlockNote blocks, after what was there. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { getDocument } from "@blocknote/server-util/dom";

const win = getDocument().defaultView!;
Object.assign(globalThis, { window: win, document: win.document });
for (const k of ["Node", "HTMLElement", "Element", "DOMParser", "MutationObserver", "getComputedStyle", "Text"] as const) (globalThis as any)[k] ??= (win as any)[k];
const { ServerBlockNoteEditor } = await import("@blocknote/server-util");
const Y = await import("yjs");
const { appendToDoc } = await import("./collab-append");

test("captured blocks land at the end of the page body", () => {
  const editor = ServerBlockNoteEditor.create();
  const doc = editor.blocksToYDoc([{ type: "paragraph", content: "existing" }], "document-store");
  appendToDoc(doc, [
    { type: "paragraph", text: "a note" },
    { type: "image", url: "/api/files/1", name: "IMG_1.jpg" },
    { type: "audio", url: "/api/files/2", name: "Voice note.webm" },
  ]);
  const blocks = editor.yDocToBlocks(doc, "document-store") as any[];
  assert.deepEqual(blocks.map((b) => b.type), ["paragraph", "paragraph", "image", "audio"]);
  assert.equal(blocks[1].content[0].text, "a note");
  assert.equal(blocks[2].props.url, "/api/files/1");
  assert.equal(blocks[2].props.name, "IMG_1.jpg");
  assert.equal(blocks[2].props.showPreview, true);
  assert.equal(blocks[3].props.url, "/api/files/2");
  assert.equal(doc.getXmlFragment("document-store").length, 1, "still one top-level blockGroup");
});

test("an empty page gets its blockGroup", () => {
  const doc = new Y.Doc();
  appendToDoc(doc, [{ type: "paragraph", text: "first" }]);
  const blocks = ServerBlockNoteEditor.create().yDocToBlocks(doc, "document-store") as any[];
  assert.equal(blocks[0].content[0].text, "first");
});

test("an inline table block carries its database and the block id it was made for", () => {
  const doc = new Y.Doc();
  appendToDoc(doc, [{ type: "inlineTable", id: "blk-1", databaseId: "db-1", viewId: "v-1" }]);
  const group = doc.getXmlFragment("document-store").get(0) as import("yjs").XmlElement;
  const container = group.get(0) as import("yjs").XmlElement;
  const node = container.get(0) as import("yjs").XmlElement;
  assert.equal(container.getAttribute("id"), "blk-1");
  assert.equal(node.nodeName, "inlineTable");
  assert.deepEqual([node.getAttribute("databaseId"), node.getAttribute("viewId"), node.getAttribute("hostBlock")], ["db-1", "v-1", "blk-1"]);
});

test("toggles nest their children, dividers have no content, replace swaps the body", () => {
  const editor = ServerBlockNoteEditor.create();
  const doc = editor.blocksToYDoc([{ type: "paragraph", content: "old" }], "document-store");
  appendToDoc(doc, [{ type: "heading", level: 1, text: "T" }, { type: "divider" }, { type: "toggleListItem", text: "Full notes", children: [{ type: "heading", level: 2, text: "Action items" }, { type: "checkListItem", text: "Do it" }] }], true);
  const blocks = editor.yDocToBlocks(doc, "document-store") as any[];
  assert.deepEqual(blocks.map((b) => b.type), ["heading", "divider", "toggleListItem"]);
  assert.deepEqual(blocks[2].children.map((b: any) => b.type), ["heading", "checkListItem"]);
  assert.equal(blocks[2].children[1].content[0].text, "Do it");
});
