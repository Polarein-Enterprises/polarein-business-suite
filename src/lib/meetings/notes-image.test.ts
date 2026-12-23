import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE_FONTS, HANDWRITTEN, MORE_FONTS, notesFaces } from "../page-fonts";
import { wrap } from "./notes-image";

test("a heading never has the face of its subheadings, whatever font is chosen", () => {
  for (const id of [HANDWRITTEN.id, ...BASE_FONTS.map((f) => f.id), ...MORE_FONTS.map((f) => f.id)]) {
    const f = notesFaces(id);
    const first = (s: string) => s.split(",")[0].trim();
    assert.notEqual(first(f.heading), first(f.subheading), id);
  }
});

test("lines keep every word, stay within the width and cut a word that is too long", () => {
  const measure = (r: { text: string }) => [...r.text].length;
  const words = (ls: { text: string }[][]) => ls.map((l) => l.map((r) => r.text).join(""));
  assert.deepEqual(words(wrap([{ text: "send the " }, { text: "price list", bold: true }], 10, measure)), ["send the ", "price list"]);
  const long = words(wrap([{ text: "a abcdefghijklmnop b" }], 5, measure));
  assert.equal(long.join("").replace(/ /g, ""), "aabcdefghijklmnopb");
  assert.ok(long.every((l) => l.trimEnd().length <= 5), long.join("|"));
});
