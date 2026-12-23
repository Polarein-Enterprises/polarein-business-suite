import assert from "node:assert/strict";
import { test } from "node:test";
import { resizeDate } from "./calendar";

test("TB-3 and TB-16: dragging an edge sets the first or last day and keeps the times", () => {
  assert.equal(resizeDate("2026-12-10", "end", "2026-12-12"), "2026-12-10/2026-12-12");
  assert.equal(resizeDate("2026-12-10/2026-12-12", "end", "2026-12-10"), "2026-12-10"); // back to one day
  assert.equal(resizeDate("2026-12-10/2026-12-12", "start", "2026-12-08"), "2026-12-08/2026-12-12");
  assert.equal(resizeDate("2026-12-10/2026-12-12", "start", "2026-12-20"), "2026-12-12"); // never past the other end
  assert.equal(resizeDate("2026-12-10/2026-12-12", "end", "2026-12-01"), "2026-12-10");
  assert.equal(resizeDate("2026-12-10T09:30", "end", "2026-12-11"), "2026-12-10T09:30/2026-12-11T09:30");
});
