import assert from "node:assert/strict";
import { test } from "node:test";
import { canResizeBar, resizeBar, resizeDate } from "./calendar";

test("TB-3 and TB-16: dragging an edge sets the first or last day and keeps the times", () => {
  assert.equal(resizeDate("2026-12-10", "end", "2026-12-12"), "2026-12-10/2026-12-12");
  assert.equal(resizeDate("2026-12-10/2026-12-12", "end", "2026-12-10"), "2026-12-10"); // back to one day
  assert.equal(resizeDate("2026-12-10/2026-12-12", "start", "2026-12-08"), "2026-12-08/2026-12-12");
  assert.equal(resizeDate("2026-12-10/2026-12-12", "start", "2026-12-20"), "2026-12-12"); // never past the other end
  assert.equal(resizeDate("2026-12-10/2026-12-12", "end", "2026-12-01"), "2026-12-10");
  assert.equal(resizeDate("2026-12-10T09:30", "end", "2026-12-11"), "2026-12-10T09:30/2026-12-11T09:30");
});

test("TB-16: an edge of a timeline bar writes one column, and only one that can be written", () => {
  const from = { id: "s", type: "date" }, to = { id: "e", type: "date" }, made = { id: "c", type: "created_time" };
  // The end column can't be written: no right handle, and nothing goes into the start column instead.
  assert.equal(canResizeBar("end", from, made), false);
  assert.equal(canResizeBar("start", from, made), true);
  assert.equal(resizeBar({ s: "2026-12-10" }, from, made, { start: "2026-12-10", end: "2026-12-12" }, "end", 1), null);
  assert.equal(canResizeBar("start", made, to), false);
  // A range in the end column changes its last day only.
  assert.deepEqual(resizeBar({ s: "2026-12-05", e: "2026-12-10/2026-12-12" }, from, to, { start: "2026-12-05", end: "2026-12-12" }, "end", 1), { propId: "e", value: "2026-12-10/2026-12-13" });
  // A single end date moves, down to the bar's first day.
  assert.deepEqual(resizeBar({ s: "2026-12-05", e: "2026-12-12T17:00" }, from, to, { start: "2026-12-05", end: "2026-12-12" }, "end", -4), { propId: "e", value: "2026-12-08T17:00" });
  assert.deepEqual(resizeBar({ s: "2026-12-05", e: "2026-12-12" }, from, to, { start: "2026-12-05", end: "2026-12-12" }, "end", -30), { propId: "e", value: "2026-12-05" });
  assert.deepEqual(resizeBar({ s: "2026-12-05" }, from, to, { start: "2026-12-05", end: "2026-12-05" }, "end", 2), { propId: "e", value: "2026-12-07" });
  // Left edge with its own end column: a single start date moves (it doesn't turn into a range), up to the bar's last day.
  assert.deepEqual(resizeBar({ s: "2026-12-10", e: "2026-12-12" }, from, to, { start: "2026-12-10", end: "2026-12-12" }, "start", -2), { propId: "s", value: "2026-12-08" });
  assert.deepEqual(resizeBar({ s: "2026-12-10", e: "2026-12-12" }, from, to, { start: "2026-12-10", end: "2026-12-12" }, "start", 9), { propId: "s", value: "2026-12-12" });
  assert.deepEqual(resizeBar({ s: "2026-12-10/2026-12-11", e: "2026-12-12" }, from, to, { start: "2026-12-10", end: "2026-12-12" }, "start", -2), { propId: "s", value: "2026-12-08/2026-12-11" });
  // One column holds the whole range.
  assert.deepEqual(resizeBar({ s: "2026-12-10" }, from, undefined, { start: "2026-12-10", end: "2026-12-10" }, "end", 2), { propId: "s", value: "2026-12-10/2026-12-12" });
  assert.deepEqual(resizeBar({ s: "2026-12-10" }, from, from, { start: "2026-12-10", end: "2026-12-10" }, "start", -2), { propId: "s", value: "2026-12-08/2026-12-10" });
});
