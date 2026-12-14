import assert from "node:assert/strict";
import { test } from "node:test";
import { snapLines, snapMove, snapResize } from "./board-snap";

const board = { w: 600, h: 400 };
const other = { x: 100, y: 100, w: 100, h: 50 }; // lines x 100/150/200, y 100/125/150
const lines = snapLines([other], board);

test("left edge snaps to another box's left edge within 6 px, with a guide", () => {
  const { rect, guides } = snapMove({ x: 104, y: 300, w: 80, h: 40 }, lines);
  assert.equal(rect.x, 100);
  assert.equal(rect.y, 300, "nothing near on y");
  assert.deepEqual(guides, { x: [100], y: [] });
});

test("centre snaps to another box's centre", () => {
  const { rect, guides } = snapMove({ x: 113, y: 250, w: 80, h: 40 }, lines); // centre 153 → 150
  assert.equal(rect.x, 110);
  assert.ok(guides.x.includes(150));
});

test("box snaps to the board's edges and centre", () => {
  assert.equal(snapMove({ x: 3, y: 357, w: 50, h: 40 }, lines).rect.y, 360); // bottom 397 → 400
  assert.equal(snapMove({ x: 3, y: 300, w: 50, h: 40 }, lines).rect.x, 0);
  assert.equal(snapMove({ x: 272, y: 300, w: 50, h: 40 }, lines).rect.x, 275); // centre 297 → 300
});

test("exactly 6 px snaps; 7 px does not", () => {
  assert.equal(snapMove({ x: 106, y: 300, w: 10, h: 10 }, lines).rect.x, 100);
  const far = snapMove({ x: 107, y: 300, w: 10, h: 10 }, lines);
  assert.equal(far.rect.x, 107);
  assert.deepEqual(far.guides.x, []);
});

test("resize snaps only the moving edge, and keeps the aspect ratio", () => {
  assert.equal(snapResize({ x: 300, y: 300, w: 96, h: 40 }, "se", lines).rect.w, 96, "right edge 396: nothing within 6 px");
  const r = snapResize({ x: 20, y: 200, w: 176, h: 88 }, "se", lines, 2).rect; // right 196 → 200
  assert.deepEqual(r, { x: 20, y: 200, w: 180, h: 90 });
  const nw = snapResize({ x: 97, y: 260, w: 50, h: 50 }, "nw", lines).rect; // left 97 → 100
  assert.deepEqual(nw, { x: 100, y: 260, w: 47, h: 50 });
});
