import assert from "node:assert/strict";
import { test } from "node:test";
import { weekOf } from "./week";

test("week runs Monday to Sunday, across a month end", () => {
  const w = weekOf("2026-12-31"); // a Thursday
  assert.equal(w.start, "2026-12-28");
  assert.deepEqual([w.days[0], w.days[6]], ["2026-12-28", "2027-01-03"]);
  assert.equal(w.prev, "2026-12-21");
  assert.equal(w.next, "2027-01-04");
  assert.equal(weekOf("2026-12-28").start, "2026-12-28"); // a Monday stays
  assert.equal(weekOf("2027-01-03").start, "2026-12-28"); // a Sunday belongs to the week before
});
