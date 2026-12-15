import assert from "node:assert/strict";
import { test } from "node:test";
import { duration, groupLabel } from "./group";

test("groups by day in the workspace time zone", () => {
  const tz = "Asia/Kolkata";
  const now = new Date("2026-12-17T06:00:00Z"); // Thursday 11:30 IST
  assert.equal(groupLabel(new Date("2026-12-16T19:00:00Z"), tz, now), "Today"); // 00:30 IST Thursday
  assert.equal(groupLabel(new Date("2026-12-16T18:00:00Z"), tz, now), "Yesterday"); // 23:30 IST Wednesday
  assert.equal(groupLabel(new Date("2026-12-14T05:00:00Z"), tz, now), "This week"); // Monday
  assert.equal(groupLabel(new Date("2026-12-13T05:00:00Z"), tz, now), "December"); // Sunday, last week
  assert.equal(groupLabel(new Date("2025-11-03T05:00:00Z"), tz, now), "November 2025");
  assert.equal(duration(0), null);
  assert.equal(duration(65 * 60_000), "1 h 5 min");
});
