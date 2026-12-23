/*
 * R32-3 / R32-4: what the editor holds has a form outside it. server/blocknote-worker.mjs makes every export, print,
 * present and public page, and y-prosemirror drops what it doesn't know without a word.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import ts from "typescript";
import * as Y from "yjs";

const root = path.resolve(import.meta.dirname, "../..");
const worker = new Worker(path.join(root, "server/blocknote-worker.mjs"));
test.after(() => worker.terminate());
let next = 0;
const call = <T,>(op: string, arg?: unknown) =>
  new Promise<T>((resolve, reject) => {
    const id = ++next;
    const on = (m: { id: number; result?: T; error?: string }) => {
      if (m.id !== id) return;
      worker.off("message", on);
      if (m.error) reject(new Error(m.error));
      else resolve(m.result as T);
    };
    worker.on("message", on);
    worker.postMessage({ id, op, arg });
  });

/** The type names of the page editor's schema, read from its source (the module itself needs a browser). */
function editorTypes(key: "blockSpecs" | "inlineContentSpecs") {
  const file = ts.createSourceFile("blocks.tsx", readFileSync(path.join(root, "src/components/editor/blocks.tsx"), "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.name.getText() === "pageSchema") {
      const arg = (n.initializer as ts.CallExpression).arguments[0] as ts.ObjectLiteralExpression;
      const specs = arg.properties.find((p) => p.name?.getText() === key) as ts.PropertyAssignment;
      for (const p of (specs.initializer as ts.ObjectLiteralExpression).properties) if (!ts.isSpreadAssignment(p)) names.push(p.name!.getText());
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return names;
}

test("every block and inline type of the editor is known to the exporter", async () => {
  const known = await call<{ blocks: string[]; inline: string[] }>("types");
  const blocks = editorTypes("blockSpecs");
  const inline = editorTypes("inlineContentSpecs");
  assert.ok(blocks.includes("callout") && inline.includes("mention"), "the schema was read");
  assert.deepEqual(blocks.filter((t) => !known.blocks.includes(t)), [], "blocks with no export form (server/blocknote-worker.mjs)");
  assert.deepEqual(inline.filter((t) => !known.inline.includes(t)), [], "inline types with no export form");
});

function el(name: string, attrs: Record<string, string> = {}) {
  const e = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}
/** A paragraph of text and inline elements, then one block of each given type, the whole inside two columns too. */
function body(inline: Y.XmlElement[], blocks: Y.XmlElement[]) {
  const doc = new Y.Doc();
  const group = el("blockGroup");
  doc.getXmlFragment("document-store").insert(0, [group]);
  for (const node of [el("paragraph"), ...blocks]) {
    const c = el("blockContainer", { id: randomUUID() });
    group.push([c]);
    c.insert(0, [node]);
    if (node.nodeName === "paragraph") {
      const t = new Y.XmlText();
      node.push([t]);
      t.insert(0, "start ");
      if (inline.length) node.push(inline);
    }
  }
  return Y.encodeStateAsUpdate(doc);
}

test("link chips and reminders keep their text, address and date", async () => {
  const state = body(
    [el("linkMention", { url: "https://example.com/a", title: "ZZ Linked thing" }), el("linkMention", { url: "", title: "Not shared with you" }), el("reminder", { at: "2026-12-24T03:30:00.000Z" })],
    [],
  );
  const md = await call<string>("stateToMarkdown", state);
  const html = await call<string>("stateToHTML", state);
  for (const out of [md, html]) {
    assert.ok(out.includes("ZZ Linked thing") && out.includes("https://example.com/a"), out);
    assert.ok(out.includes("Not shared with you"), out);
    assert.ok(out.includes("2026-12-24 03:30 UTC"), out);
  }
});

test("table, meeting and synced blocks say what stood there", async () => {
  const state = body([], [el("linkedView", { databaseId: randomUUID() }), el("inlineTable", { databaseId: randomUUID() }), el("meeting_list"), el("synced", { syncedId: randomUUID() }), el("button", { config: "" }), el("breadcrumb"), el("meetingLink", { meetingId: "", title: "Not shared with you" })]);
  const parts = await call<{ type: string; html: string }[]>("stateToBlocksHTML", state);
  // Each keeps its own top-level block, so the public page can put its note there.
  assert.deepEqual(parts.map((p) => p.type), ["paragraph", "linkedView", "inlineTable", "meeting_list", "synced", "button", "breadcrumb", "meetingLink"]);
  const md = await call<string>("stateToMarkdown", state);
  for (const words of ["Linked database view (open in PBS to view)", "Inline table (open in PBS to view)", "Meeting list (open in PBS to view)", "Synced block (open in PBS to view)", "Not shared with you"]) assert.ok(md.includes(words), `${words}\n${md}`);
});
