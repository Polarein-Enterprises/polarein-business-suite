import assert from "node:assert/strict";
import { test } from "node:test";
import { shiftDay, touchSwipe } from "./swipe";

test("touchSwipe", () => {
  const s = { x: 200, y: 100, t: 0 };
  assert.equal(touchSwipe(s, { x: 100, y: 110, t: 300 }), 1);
  assert.equal(touchSwipe(s, { x: 300, y: 110, t: 300 }), -1);
  assert.equal(touchSwipe(s, { x: 150, y: 100, t: 300 }), 0); // too short
  assert.equal(touchSwipe(s, { x: 100, y: 100, t: 700 }), 0); // too slow
  assert.equal(touchSwipe(s, { x: 100, y: 260, t: 300 }), 0); // vertical scroll
});

test("shiftDay", () => {
  assert.equal(shiftDay("2026-12-31", "day", 1), "2027-01-01");
  assert.equal(shiftDay("2026-12-22", "week", -1), "2026-12-15");
  assert.equal(shiftDay("2026-01-31", "month", 1), "2026-02-28");
  assert.equal(shiftDay("2026-01-15", "month", -1), "2025-12-15");
});
