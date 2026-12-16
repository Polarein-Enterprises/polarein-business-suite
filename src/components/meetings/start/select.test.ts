import assert from "node:assert/strict";
import { test } from "node:test";
import { pick, selectAll, step, type Selection } from "./select";

const order = ["a", "b", "c", "d", "e"];
const none: Selection = { ids: new Set(), anchor: null };
const list = (s: Selection) => [...s.ids].sort();

test("plain click replaces, cmd toggles, shift ranges from the anchor", () => {
  let s = pick(order, none, "b");
  assert.deepEqual(list(s), ["b"]);
  s = pick(order, s, "d", { toggle: true });
  assert.deepEqual(list(s), ["b", "d"]);
  s = pick(order, s, "d", { toggle: true });
  assert.deepEqual(list(s), ["b"]);
  s = pick(order, s, "e", { range: true }); // anchor moved to d on the last toggle
  assert.deepEqual(list(s), ["d", "e"]);
  s = pick(order, s, "a", { toggle: true, range: true }); // adds d..a to what is selected
  assert.deepEqual(list(s), ["a", "b", "c", "d", "e"]);
  s = pick(order, s, "c"); // plain click collapses
  assert.deepEqual(list(s), ["c"]);
});

test("shift without an anchor acts as a plain click; hidden selections survive select-all", () => {
  assert.deepEqual(list(pick(order, none, "c", { range: true })), ["c"]);
  const hidden: Selection = { ids: new Set(["zed"]), anchor: null };
  assert.deepEqual(list(selectAll(order, hidden)), ["a", "b", "c", "d", "e", "zed"]);
});

test("arrow keys clamp", () => {
  assert.equal(step(order, null, 1), "a");
  assert.equal(step(order, null, -1), "e");
  assert.equal(step(order, "e", 1), "e");
  assert.equal(step(order, "b", -1), "a");
  assert.equal(step([], null, 1), null);
});
