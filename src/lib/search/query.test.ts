import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSearchQuery as q } from "./query";

test("prefix words", () => assert.equal(q("Budget plan").tsquery, "'budget':* & 'plan':*"));
test("Hindi query matches normalised form", () => {
  assert.equal(q("मिठाई").tsquery, "'मिठाई':*");
  assert.equal(q("हँसी").tsquery, q("हंसी").tsquery);
});
test("quoted phrase is side by side, exact", () => {
  assert.equal(q('"red car" fast').tsquery, "('red' <-> 'car') & 'fast':*");
});
test("tsquery operators are neutralised", () => {
  const p = q("a:* | b & !c (d) ' \\ x");
  assert.equal(p.tsquery, "'a':* & 'b':* & 'c':* & 'd':* & 'x':*");
});
test("empty and punctuation-only", () => {
  assert.equal(q("").tsquery, "");
  assert.equal(q(" ।!! ").tsquery, "");
});
test("at most 8 words, 200 characters", () => {
  const p = q("a b c d e f g h i j");
  assert.equal(p.words.length, 8);
  assert.equal(p.truncated, true);
  assert.equal(q("x".repeat(500)).words[0].length, 200);
});
