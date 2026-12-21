import assert from "node:assert/strict";
import { test } from "node:test";
import { canJoin, dayLabel, groupByDay, splitSections, startsIn, statusChip, timeText, zonedToUtc, type Row } from "./sections";

const tz = "Asia/Kolkata";
const now = new Date("2026-12-16T06:30:00Z"); // Wednesday 12:00 IST
const row = (id: string, status: string, heldAt: string, extra: Partial<Row> = {}): Row => ({ id, status, heldAt, scheduledEnd: null, summaryStatus: "none", joinUrl: null, recordedMs: 0, ...extra });

test("sections: live, today and upcoming soonest first, recent newest first by day", () => {
  const items = [
    row("past1", "ready", "2026-12-15T05:00:00Z"),
    row("up2", "scheduled", "2026-12-18T05:00:00Z"),
    row("live", "recording", "2026-12-16T05:00:00Z"),
    row("t2", "scheduled", "2026-12-16T11:00:00Z"),
    row("t1", "scheduled", "2026-12-16T08:00:00Z"),
    row("up1", "scheduled", "2026-12-17T05:00:00Z"),
    row("missed", "scheduled", "2026-12-14T05:00:00Z"),
    row("gone", "cancelled", "2026-12-16T09:00:00Z"),
    row("t1", "scheduled", "2026-12-16T08:00:00Z"), // duplicate
    row("past2", "ready", "2026-12-15T09:00:00Z"),
  ];
  const s = splitSections(items, tz, now);
  assert.deepEqual(s.live.map((m) => m.id), ["live"]);
  assert.deepEqual(s.today.map((m) => m.id), ["t1", "gone", "t2"]);
  assert.deepEqual(s.upcoming.map((m) => m.id), ["up1", "up2"]);
  assert.deepEqual(s.past.map((g) => [g.label, g.items.map((m) => m.id)]), [["Yesterday", ["past2", "past1"]], ["Mon 14 Dec", ["missed"]]]);
  assert.deepEqual(groupByDay(s.upcoming, tz, now).map((g) => g.label), ["Tomorrow", "Fri 18 Dec"]);
});

test("a planned meeting late on today's date in the workspace zone stays in Today", () => {
  const s = splitSections([row("late", "scheduled", "2026-12-16T18:00:00Z")], tz, now); // 23:30 IST
  assert.equal(s.today.length, 1);
  assert.equal(dayLabel(new Date("2025-01-02T05:00:00Z"), tz, now), "Thu 2 Jan 2025");
});

test("status chips", () => {
  assert.equal(statusChip(row("a", "recording", "2026-12-16T05:00:00Z"), now).label, "Live");
  assert.equal(statusChip(row("a", "scheduled", "2026-12-16T08:00:00Z"), now).label, "Scheduled");
  assert.equal(statusChip(row("a", "scheduled", "2026-12-14T08:00:00Z"), now).label, "Not held");
  assert.equal(statusChip(row("a", "ready", "2026-12-15T08:00:00Z", { summaryStatus: "running" }), now).label, "Summary pending");
  assert.equal(statusChip(row("a", "ready", "2026-12-15T08:00:00Z", { summaryStatus: "ready" }), now).label, "Ended");
  assert.equal(statusChip(row("a", "cancelled", "2026-12-15T08:00:00Z"), now).label, "Cancelled");
});

test("Join shows 15 minutes before the start until the planned end", () => {
  const link = "https://meet.example.com/x";
  const at = (iso: string) => row("a", "scheduled", iso, { joinUrl: link, scheduledEnd: "2026-12-16T07:30:00Z" });
  assert.equal(canJoin(at("2026-12-16T06:50:00Z"), now), false);
  assert.equal(canJoin(at("2026-12-16T06:40:00Z"), now), true);
  assert.equal(canJoin(at("2026-12-16T06:00:00Z"), now), true);
  assert.equal(canJoin(row("a", "scheduled", "2026-12-16T04:00:00Z", { joinUrl: link, scheduledEnd: "2026-12-16T05:00:00Z" }), now), false); // over
  assert.equal(canJoin(row("a", "recording", "2026-12-16T05:00:00Z", { joinUrl: link }), now), true);
  assert.equal(canJoin(row("a", "scheduled", "2026-12-16T06:40:00Z"), now), false); // no link
  assert.equal(canJoin(row("a", "ready", "2026-12-16T06:40:00Z", { joinUrl: link }), now), false);
});

test("time text and zone conversion", () => {
  assert.equal(timeText(row("a", "scheduled", "2026-12-16T04:30:00Z", { scheduledEnd: "2026-12-16T05:15:00Z" }), tz), "10:00 – 10:45 · 45 min");
  assert.equal(timeText(row("a", "ready", "2026-12-16T04:32:00Z", { recordedMs: 42 * 60_000 }), tz), "10:02 · 42 min");
  assert.equal(zonedToUtc("2026-12-16", "10:00", tz)?.toISOString(), "2026-12-16T04:30:00.000Z");
  assert.equal(zonedToUtc("2026-07-01", "09:00", "America/New_York")?.toISOString(), "2026-07-01T13:00:00.000Z");
  assert.equal(zonedToUtc("2026-12-16", "", tz), null);
});

test("a meeting that ended with nothing recorded says Not recorded and never Summary failed", () => {
  assert.deepEqual(statusChip(row("n", "not_recorded", "2026-12-16T05:00:00Z", { summaryStatus: "failed" }), now), { label: "Not recorded", tone: "neutral" });
});

test("the single list shows Scheduled and Ended chips; startsIn only within the hour", () => {
  assert.equal(statusChip(row("a", "scheduled", "2026-12-16T09:00:00Z"), now).label, "Scheduled");
  assert.equal(statusChip(row("b", "ready", "2026-12-15T05:00:00Z"), now).label, "Ended");
  assert.equal(statusChip(row("c", "failed", "2026-12-15T05:00:00Z"), now).label, "Failed");
  assert.equal(statusChip(row("d", "recording", "2026-12-16T05:00:00Z"), now).label, "Live");
  assert.equal(startsIn(row("e", "scheduled", "2026-12-16T06:36:00Z"), now), "Starts in 6 min");
  assert.equal(startsIn(row("f", "scheduled", "2026-12-16T09:00:00Z"), now), null);
  assert.equal(startsIn(row("g", "ready", "2026-12-16T06:36:00Z"), now), null);
});
