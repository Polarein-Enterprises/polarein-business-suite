import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeSearchText as n } from "./normalize";

test("English: case, accents, punctuation", () => {
  assert.equal(n("  Café, MENU!! "), "cafe menu");
});
test("Hindi: nukta letters equal their base", () => {
  assert.equal(n("ज़िंदगी"), n("जिंदगी"));
  assert.equal(n("\u0958"), "\u0915"); // precomposed क़
});
test("Hindi: chandrabindu equals anusvara", () => {
  assert.equal(n("हँसी"), n("हंसी"));
});
test("Hindi: danda dropped, ZWJ/ZWNJ removed", () => {
  assert.equal(n("मिठाई।"), "मिठाई");
  assert.equal(n("क्\u200dष"), n("क्ष"));
  assert.equal(n("राम॥श्याम"), "राम श्याम");
});
test("Hindi vowel signs survive", () => {
  assert.equal(n("मिठाई"), "मिठाई");
});
