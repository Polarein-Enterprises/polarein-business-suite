import assert from "node:assert/strict";
import { test } from "node:test";
import { filesToTree, fileName, splitTitle, treeToFiles } from "./md-tree";
import { instantiatePages } from "./page-templates";
import { makeZip, readZip } from "./zip";

test("file names are safe and siblings unique", () => {
  assert.equal(fileName("a/b:c?"), "a-b-c-");
  assert.equal(fileName("  "), "Untitled");
  assert.equal(fileName(".."), "Untitled");
  const files = treeToFiles([
    { key: "r", parent: null, title: "Root", markdown: "Body" },
    { key: "a", parent: "r", title: "Notes", markdown: "A" },
    { key: "b", parent: "r", title: "notes", markdown: "B" },
    { key: "c", parent: "a", title: "", markdown: "" },
  ]);
  assert.deepEqual(files.map((f) => f.name), ["Root.md", "Root/Notes.md", "Root/Notes/Untitled.md", "Root/notes (2).md"]);
  assert.equal(files[0].text, "# Root\n\nBody\n");
});

test("export and import round trip through a zip", () => {
  const tree = [
    { key: "r", parent: null, title: "Root", markdown: "Hello **world**" },
    { key: "a", parent: "r", title: "Child", markdown: "- one\n- two" },
    { key: "b", parent: "a", title: "Grand ✓", markdown: "x" },
  ];
  const zip = makeZip(treeToFiles(tree).map((f) => ({ name: f.name, data: new TextEncoder().encode(f.text) })));
  const back = filesToTree(readZip(zip).map((e) => ({ name: e.name, text: new TextDecoder().decode(e.data) })));
  const ordered = instantiatePages(back);
  assert.deepEqual(ordered.map((p) => [p.title, p.markdown]), [["Root", "Hello **world**"], ["Child", "- one\n- two"], ["Grand ✓", "x"]]);
  assert.equal(ordered[1].parentId, ordered[0].id);
  assert.equal(ordered[2].parentId, ordered[1].id);
});

test("Notion names, folders without a page, hidden files", () => {
  const tree = filesToTree([
    { name: "Wiki 0123456789abcdef0123456789abcdef.md", text: "no heading here" },
    { name: "Wiki 0123456789abcdef0123456789abcdef/Data/Row.md", text: "# Row\nbody" },
    { name: "__MACOSX/._Wiki.md", text: "junk" },
    { name: "notes.txt", text: "skip" },
  ]);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].title, "Wiki");
  assert.equal(tree[1].parent, tree[0].key);
  assert.deepEqual(splitTitle("x", "# T #\n\nrest"), { title: "T", markdown: "rest" });
});

test("instantiatePages drops cycles and keeps orphans top-level", () => {
  const out = instantiatePages([
    { key: "a", parent: "b" },
    { key: "b", parent: "a" },
    { key: "c", parent: "missing" },
  ]);
  assert.deepEqual(out.map((n) => [n.key, n.parentId]), [["c", null]]);
});

test("readZip rejects non-zips", () => {
  assert.throws(() => readZip(new TextEncoder().encode("not a zip at all, not even close.")), /isn't a .zip/);
});

test("4A: equations export to Markdown as $$…$$ and $…$ (the export worker, server/blocknote-worker.mjs)", async () => {
  const { Worker } = await import("node:worker_threads");
  const w = new Worker(new URL("../../server/blocknote-worker.mjs", import.meta.url));
  let next = 0;
  const call = (op: string, arg: unknown) =>
    new Promise<any>((resolve, reject) => {
      const id = ++next;
      const on = (m: { id: number; result?: unknown; error?: string }) => {
        if (m.id !== id) return;
        w.off("message", on);
        if (m.error !== undefined) reject(new Error(m.error));
        else resolve(m.result);
      };
      w.on("message", on);
      w.postMessage({ id, op, arg });
    });
  try {
    const state = await call("blocksToState", [
      { type: "equation", content: "E=mc^2" },
      { type: "paragraph", content: ["Area ", { type: "inlineEquation", content: "\\pi r^2" }, " here"] },
    ]);
    const md: string = await call("stateToMarkdown", state);
    assert.match(md, /^\$\$E=mc\^2\$\$$/m);
    assert.match(md, /Area \$\\pi r\^2\$ here/);
  } finally {
    await w.terminate();
  }
});
