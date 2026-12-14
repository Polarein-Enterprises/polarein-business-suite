import assert from "node:assert/strict";
import { test } from "node:test";
import { addedMessage, emptySelection, select } from "./people-selection";

const ids = ["a", "b", "c", "d", "e"];

test("click selects one and sets the anchor", () => {
  assert.deepEqual(select(ids, { selected: ["a", "b"], anchor: "a" }, "c", "one"), { selected: ["c"], anchor: "c" });
});

test("shift selects the range from the anchor, either direction, keeping the anchor", () => {
  const s = select(ids, emptySelection, "b", "one");
  assert.deepEqual(select(ids, s, "d", "range"), { selected: ["b", "c", "d"], anchor: "b" });
  const back = select(ids, select(ids, s, "d", "range"), "a", "range");
  assert.deepEqual(back, { selected: ["a", "b"], anchor: "b" });
  assert.deepEqual(select(ids, emptySelection, "c", "range"), { selected: ["c"], anchor: "c" });
});

test("toggle flips one row, keeps display order and moves the anchor", () => {
  const s = select(ids, { selected: ["d"], anchor: "d" }, "b", "toggle");
  assert.deepEqual(s, { selected: ["b", "d"], anchor: "b" });
  assert.deepEqual(select(ids, s, "d", "toggle"), { selected: ["b"], anchor: "d" });
  assert.deepEqual(select(ids, select(ids, s, "d", "toggle"), "e", "range").selected, ["d", "e"]);
});

test("addedMessage", () => {
  assert.equal(addedMessage(3, 3, "Vareeka"), "Added 3 people to Vareeka");
  assert.equal(addedMessage(1, 1, "Vareeka"), "Added 1 person to Vareeka");
  assert.equal(addedMessage(0, 2, "Vareeka"), "Already members of Vareeka");
  assert.equal(addedMessage(1, 2, "V"), "Added 1 person to V, the rest were already members");
});
