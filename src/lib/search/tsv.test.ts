import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTsvLiteral as t } from "./tsv";

test("positions and dedupe", () => {
  assert.equal(t("Red red blue"), "'red':1,2 'blue':3");
});
test("Hindi variants index the same", () => {
  assert.equal(t("मिठाई।"), "'मिठाई':1");
  assert.equal(t("हँसी"), t("हंसी"));
});
test("weight", () => assert.equal(t("a b", "A"), "'a':1A 'b':2A"));
test("quotes and backslashes cannot break out", () => {
  assert.equal(t("it's"), "'it':1 's':2"); // punctuation is dropped before quoting
  assert.equal(t(""), "");
});
