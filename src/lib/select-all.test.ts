import assert from "node:assert/strict";
import test from "node:test";
import { editorStep, gridStep, inlineText, titleStep } from "./select-all";

test("inlineText joins runs and link text, null without inline content", () => {
  assert.equal(inlineText([{ type: "text", text: "a " }, { type: "link", content: [{ type: "text", text: "b" }] }]), "a b");
  assert.equal(inlineText(undefined), null);
});

test("editorStep: text, then all blocks", () => {
  const base = { blockText: "hello", selectedText: "", multiBlock: false, allBlocks: false };
  assert.equal(editorStep(base), "text");
  assert.equal(editorStep({ ...base, selectedText: "hel" }), "text");
  assert.equal(editorStep({ ...base, selectedText: "hello" }), "all");
  assert.equal(editorStep({ ...base, blockText: "" }), "all");
  assert.equal(editorStep({ ...base, blockText: null }), "all");
  assert.equal(editorStep({ ...base, multiBlock: true }), "all");
  assert.equal(editorStep({ ...base, allBlocks: true }), "none");
});

test("titleStep", () => {
  assert.equal(titleStep({ value: "Hi", start: 2, end: 2 }), "text");
  assert.equal(titleStep({ value: "Hi", start: 0, end: 2 }), "blocks");
  assert.equal(titleStep({ value: "", start: 0, end: 0 }), "blocks");
});

test("gridStep: cells, then rows", () => {
  const all = { r0: 0, c0: 0, r1: 2, c1: 3 };
  assert.equal(gridStep({ rows: 3, cols: 4, range: null, picked: 0 }), "cells");
  assert.equal(gridStep({ rows: 3, cols: 4, range: { ...all, c1: 1 }, picked: 0 }), "cells");
  assert.equal(gridStep({ rows: 3, cols: 4, range: all, picked: 0 }), "rows");
  assert.equal(gridStep({ rows: 3, cols: 4, range: null, picked: 1 }), "rows");
  assert.equal(gridStep({ rows: 3, cols: 4, range: all, picked: 3 }), "none");
  assert.equal(gridStep({ rows: 0, cols: 4, range: null, picked: 0 }), "none");
});
