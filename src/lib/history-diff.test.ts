import assert from "node:assert/strict";
import { test } from "node:test";
import { diffBlocks, diffHTML } from "./history-diff";

const kinds = (rows: ReturnType<typeof diffBlocks>) => rows.map((r) => r.kind);

test("an added block is marked added, in place", () => {
  const rows = diffBlocks(["<p>a</p>", "<p>c</p>"], ["<p>a</p>", "<p>b</p>", "<p>c</p>"]);
  assert.deepEqual(kinds(rows), ["same", "added", "same"]);
  assert.deepEqual(rows[1], { kind: "added", after: "<p>b</p>" });
});

test("a removed block is marked removed, in place", () => {
  const rows = diffBlocks(["<h1>t</h1>", "<p>a</p>", "<p>b</p>"], ["<h1>t</h1>", "<p>b</p>"]);
  assert.deepEqual(kinds(rows), ["same", "removed", "same"]);
  assert.deepEqual(rows[1], { kind: "removed", before: "<p>a</p>" });
});

test("an edited paragraph pairs up as changed; extra blocks in the same gap stay added", () => {
  const rows = diffBlocks(["<p>a</p>", "<p>old</p>", "<p>z</p>"], ["<p>a</p>", "<p>new</p>", "<p>more</p>", "<p>z</p>"]);
  assert.deepEqual(kinds(rows), ["same", "changed", "added", "same"]);
  assert.deepEqual(rows[1], { kind: "changed", before: "<p>old</p>", after: "<p>new</p>" });
});

test("empty and identical versions", () => {
  assert.deepEqual(diffBlocks([], []), []);
  assert.deepEqual(kinds(diffBlocks([], ["<p>a</p>"])), ["added"]);
  assert.deepEqual(kinds(diffBlocks(["<p>a</p>"], ["<p>a</p>"])), ["same"]);
});

test("the side-by-side HTML marks both sides of a change and escapes the labels", () => {
  const html = diffHTML(diffBlocks(["<p>old</p>"], ["<p>new</p>"]), "<b>then</b>", "now");
  assert.match(html, /class="c del"><p>old<\/p>/);
  assert.match(html, /class="c add"><p>new<\/p>/);
  assert.match(html, /&lt;b&gt;then&lt;\/b&gt;/);
  assert.match(html, /1 block changed/);
});
