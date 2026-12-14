import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDateRange, formatDay, pageStats, timeAgo } from "./teamspace";

test("formatDay keeps the calendar day whatever the time zone", () => {
  assert.equal(formatDay("2027-01-01"), "1 Jan 2027");
  assert.equal(formatDateRange(null, null), null);
  assert.equal(formatDateRange("2026-12-14", null), "14 Dec 2026 → Not set");
});

test("pageStats counts the last 7 days and finds the latest edit", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  const day = 24 * 60 * 60 * 1000;
  const s = pageStats([{ lastEditedAt: new Date(now - day) }, { lastEditedAt: new Date(now - 8 * day) }, { lastEditedAt: null }], now);
  assert.deepEqual(s, { total: 3, editedThisWeek: 1, lastEditedAt: new Date(now - day) });
  assert.equal(pageStats([], now).lastEditedAt, null);
});

test("timeAgo picks the largest whole unit", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  assert.equal(timeAgo(new Date(now - 20_000), now), "Just now");
  assert.equal(timeAgo(new Date(now - 5 * 60_000), now), "5 minutes ago");
  assert.equal(timeAgo(new Date(now - 36 * 3600_000), now), "1 day ago");
  assert.equal(timeAgo(new Date(now - 400 * 86400_000), now), "1 year ago");
});
