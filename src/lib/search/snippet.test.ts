import assert from "node:assert/strict";
import { test } from "node:test";
import { makeSnippet as s } from "./snippet";

const marked = (r: ReturnType<typeof s>) => r.bold.map((b) => r.text.slice(b.start, b.end));

test("English prefix hit is bold", () => {
  const r = s("The quarterly budget review", ["budg"]);
  assert.deepEqual(marked(r), ["budget"]);
});
test("Hindi variant hit", () => {
  const r = s("आज मिठाई बनी।", ["मिठाई"]);
  assert.deepEqual(marked(r), ["मिठाई"]);
  const r2 = s("बहुत हँसी आई", ["हंसी"]);
  assert.deepEqual(marked(r2), ["हँसी"]);
});
test("long text is windowed with ellipses and ranges stay aligned", () => {
  const text = "word ".repeat(100) + "needle " + "word ".repeat(100);
  const r = s(text, ["needle"]);
  assert.ok(r.text.startsWith("…") && r.text.endsWith("…"));
  assert.deepEqual(marked(r), ["needle"]);
});
test("no HTML is produced and no hit is fine", () => {
  const r = s("<b>x</b> hello", ["hello"]);
  assert.ok(r.text.includes("<b>"));
  assert.deepEqual(marked(r), ["hello"]);
  assert.deepEqual(s("nothing", ["zzz"]).bold, []);
});
