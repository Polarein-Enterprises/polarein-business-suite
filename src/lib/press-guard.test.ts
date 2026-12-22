import assert from "node:assert/strict";
import { test } from "node:test";
import { blocksRelease } from "./press-guard";

const at = { x: 100, y: 600 };

test("the press that opened a sheet picks nothing from it", () => {
  assert.equal(blocksRelease({ ...at, type: "touch" }, at, true, false), true);
  assert.equal(blocksRelease({ ...at, type: "pen" }, { x: 140, y: 600 }, true, false), true);
  assert.equal(blocksRelease({ ...at, type: "mouse" }, { x: 102, y: 601 }, true, false), true); // the menu covered a still pointer
});

test("ordinary presses, the pressed control and a mouse drag to an item still work", () => {
  assert.equal(blocksRelease({ ...at, type: "touch" }, at, false, false), false); // nothing opened: a press that began after
  assert.equal(blocksRelease({ ...at, type: "touch" }, at, true, true), false);
  assert.equal(blocksRelease({ ...at, type: "mouse" }, { x: 100, y: 660 }, true, false), false);
});
