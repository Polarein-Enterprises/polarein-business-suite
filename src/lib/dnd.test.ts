import assert from "node:assert/strict";
import { test } from "node:test";
import { dropNeighbours, placement, sortDrop, treeHit, treeShifts, type TreeItemKind, type TreeRow, mayDragScroll } from "./dnd";

/** Rows 32 px tall from y = 0; kinds default to row. */
const rows = (n: number, kinds: Record<number, TreeItemKind> = {}) => Array.from({ length: n }, (_, i) => ({ top: i * 32, height: 32, kind: kinds[i] ?? ("row" as const) }));

test("treeShifts: rows between the start and the gap slide by the block, the block slides to the gap", () => {
  const items = rows(5);
  assert.deepEqual(treeShifts(items, 1, 1, 1), [0, 0, 0, 0, 0]);
  assert.deepEqual(treeShifts(items, 1, 1, 2), [0, 0, 0, 0, 0], "right after the block is where it started");
  assert.deepEqual(treeShifts(items, 1, 1, 4), [0, 64, -32, -32, 0]);
  assert.deepEqual(treeShifts(items, 1, 1, 5), [0, 96, -32, -32, -32], "to the end");
  assert.deepEqual(treeShifts(items, 3, 3, 0), [32, 32, 32, -96, 0]);
  // A block of two (a row and its open child) moving up past one row.
  assert.deepEqual(treeShifts(items, 2, 3, 1), [0, 64, -32, -32, 0]);
});

test("treeHit: quarters open a gap, the middle points at the row, the gap itself keeps", () => {
  const items = rows(4);
  assert.deepEqual(treeHit(items, 0, 0, 0, 70), { type: "gap", at: 2, where: "before", index: 2 });
  assert.deepEqual(treeHit(items, 0, 0, 0, 48), { type: "on", index: 1 });
  assert.deepEqual(treeHit(items, 0, 0, 0, 60), { type: "gap", at: 2, where: "after", index: 1 });
  assert.deepEqual(treeHit(items, 0, 0, 0, 10), { type: "keep" }, "over the block's own place");
  assert.deepEqual(treeHit(items, 0, 0, 0, 500), { type: "keep" }, "outside every row");
});

test("treeHit is stable: the zone that opened a gap still holds once the gap is drawn", () => {
  const items = rows(6);
  // Dragging row 0 down: the bottom quarter of row 2 opens a gap after it...
  const first = treeHit(items, 0, 0, 0, 2 * 32 + 28);
  assert.equal(first.type, "gap");
  const at = first.type === "gap" ? first.at : -1;
  // ...rows 1-2 slide up, the pointer is now inside the gap: keep.
  assert.deepEqual(treeHit(items, 0, 0, at, 2 * 32 + 28), { type: "keep" });
  // Dragging row 5 up: the top quarter of row 2 opens a gap before it; row 2 slides down and stays under the pointer's zone.
  const up = treeHit(items, 5, 5, 5, 2 * 32 + 4);
  assert.deepEqual(up, { type: "gap", at: 2, where: "before", index: 2 });
  assert.deepEqual(treeHit(items, 5, 5, 2, 2 * 32 + 4), { type: "keep" });
});

test("treeHit: headers are targets, empty homes take the gap", () => {
  const items = rows(4, { 2: "header", 3: "empty" });
  assert.deepEqual(treeHit(items, 0, 0, 0, 2 * 32 + 2), { type: "on", index: 2 });
  assert.deepEqual(treeHit(items, 0, 0, 0, 3 * 32 + 30), { type: "gap", at: 3, where: "before", index: 3 });
});

const tree: TreeRow[] = [
  { id: "a", parentId: null, home: "t1", depth: 0 },
  { id: "b", parentId: null, home: "t1", depth: 0 },
  { id: "b1", parentId: "b", home: "t1", depth: 1 },
  { id: "b2", parentId: "b", home: "t1", depth: 1 },
  { id: "c", parentId: null, home: "t1", depth: 0 },
  { id: "m", parentId: null, home: null, depth: 0 },
];

test("placement: before and after a row, first child of an open row, end of a subtree", () => {
  assert.deepEqual(placement(tree, "b", "before"), { parentId: null, home: "t1", beforeId: "a", afterId: "b", depth: 0 });
  assert.deepEqual(placement(tree, "b", "after"), { parentId: "b", home: "t1", beforeId: null, afterId: "b1", depth: 1 });
  assert.deepEqual(placement(tree, "b2", "after"), { parentId: "b", home: "t1", beforeId: "b2", afterId: null, depth: 1 });
  assert.deepEqual(placement(tree, "c", "before"), { parentId: null, home: "t1", beforeId: "b", afterId: "c", depth: 0 });
  assert.deepEqual(placement(tree, "c", "after"), { parentId: null, home: "t1", beforeId: "c", afterId: null, depth: 0 }, "roots of another home are not siblings");
  assert.deepEqual(placement(tree, "m", "before"), { parentId: null, home: null, beforeId: null, afterId: "m", depth: 0 });
  assert.equal(placement(tree, "x", "before"), null);
});

test("dropNeighbours gives the two ids the dragged one lands between", () => {
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(dropNeighbours(ids, "d", "a", "before"), { beforeId: null, afterId: "a" });
  assert.deepEqual(dropNeighbours(ids, "a", "d", "after"), { beforeId: "d", afterId: null });
  assert.deepEqual(dropNeighbours(ids, "a", "c", "before"), { beforeId: "b", afterId: "c" });
  assert.deepEqual(dropNeighbours(ids, "d", "b", "after"), { beforeId: "b", afterId: "c" });
});

test("dropNeighbours is null when nothing would move", () => {
  const ids = ["a", "b", "c"];
  assert.equal(dropNeighbours(ids, "b", "b", "before"), null);
  assert.equal(dropNeighbours(ids, "b", "c", "before"), null);
  assert.equal(dropNeighbours(ids, "b", "a", "after"), null);
  assert.equal(dropNeighbours(ids, "b", "x", "after"), null);
});

test("sortDrop: the dragged item takes the place of the one it is over", () => {
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(sortDrop(ids, "a", "c"), { beforeId: "c", afterId: "d" });
  assert.deepEqual(sortDrop(ids, "d", "b"), { beforeId: "a", afterId: "b" });
  assert.equal(sortDrop(ids, "b", "b"), null);
});

test("a drag over the sidebar never scrolls the page under it; its own lists and the page beside it still scroll", () => {
  assert.equal(mayDragScroll(true, 40, 240), false);
  assert.equal(mayDragScroll(true, 600, 240), true);
  assert.equal(mayDragScroll(false, 40, 240), true);
  assert.equal(mayDragScroll(true, 40, 0), true); // no sidebar (phone drawer closed)
});
