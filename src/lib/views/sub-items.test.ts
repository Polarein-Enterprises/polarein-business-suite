import assert from "node:assert/strict";
import test from "node:test";
import { orderSubItems, parentRef, wouldLoop } from "./sub-items";

const row = (id: string, parent?: string, title = parent) => ({ id, title: id, props: parent ? { p: [{ id: parent, title }] } : {} });
const shape = (l: ReturnType<typeof orderSubItems>) => l.map((x) => [x.row.id, x.depth, x.outside ?? null]);

test("TB-17: children nest under a parent that is in the view", () => {
  assert.deepEqual(shape(orderSubItems([row("a"), row("c", "a"), row("b"), row("d", "c")], "p", "nested", new Set())), [["a", 0, null], ["c", 1, null], ["d", 2, null], ["b", 0, null]]);
});

test("TB-17 logic 2: a child whose parent is filtered out sits at the top level with the parent's title", () => {
  assert.deepEqual(shape(orderSubItems([row("c", "a", "Release"), row("b")], "p", "nested", new Set())), [["c", 0, "Release"], ["b", 0, null]]);
});

test("TB-17: collapsed parents hide their children; flat mode nests and greys nothing; a cycle loses no row", () => {
  assert.deepEqual(shape(orderSubItems([row("a"), row("c", "a")], "p", "nested", new Set(["a"]))), [["a", 0, null]]);
  assert.deepEqual(shape(orderSubItems([row("c", "a", "Release")], "p", "flat", new Set())), [["c", 0, null]]);
  assert.equal(orderSubItems([row("a", "b"), row("b", "a")], "p", "nested", new Set()).length, 2);
});

test("parentRef reads a link item or a bare id; wouldLoop refuses a row inside itself or its own sub-items", () => {
  assert.deepEqual(parentRef({ props: { p: ["x"] } }, "p"), { id: "x", title: "" });
  assert.equal(parentRef({ props: {} }, "p"), null);
  const rows = [row("a"), row("c", "a"), row("d", "c")];
  assert.equal(wouldLoop(rows, "p", "a", "a"), true);
  assert.equal(wouldLoop(rows, "p", "a", "d"), true);
  assert.equal(wouldLoop(rows, "p", "d", "a"), false);
});
