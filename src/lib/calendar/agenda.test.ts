import assert from "node:assert/strict";
import { test } from "node:test";
import { busyDays, groupByDay, itemDays, joinVisible, type AgendaItem } from "./agenda";

const tz = "Asia/Kolkata";
const it = (o: Partial<AgendaItem> & { id: string; start: string }): AgendaItem => ({ kind: "event", title: o.id, allDay: false, colour: "blue", ...o });
const range = { from: "2026-12-21", to: "2026-12-27" };

test("all-day first, then timed; empty days skipped except Today", () => {
  const days = groupByDay(
    [
      it({ id: "standup", start: "2026-12-22T10:00:00+05:30", end: "2026-12-22T10:30:00+05:30" }),
      it({ id: "early", start: "2026-12-22T09:00:00+05:30", end: "2026-12-22T09:30:00+05:30" }),
      it({ id: "brief", kind: "table", start: "2026-12-22", end: "2026-12-23", allDay: true }),
    ],
    tz, "2026-12-21", range,
  );
  assert.deepEqual(days.map((d) => d.date), ["2026-12-21", "2026-12-22"]); // Today kept though empty; 23-27 skipped
  assert.equal(days[0].today, true);
  assert.deepEqual(days[0].items, []);
  assert.deepEqual(days[1].items.map((i) => i.id), ["brief", "early", "standup"]);
});

test("days are the viewer's zone, not UTC", () => {
  // 23:30 UTC on the 21st is 05:00 on the 22nd in Kolkata
  const days = groupByDay([it({ id: "x", start: "2026-12-21T23:30:00Z", end: "2026-12-22T00:30:00Z" })], tz, "2026-12-21", range);
  assert.deepEqual(days.filter((d) => d.items.length).map((d) => d.date), ["2026-12-22"]);
});

test("multi-day all-day items repeat on each day; end is exclusive", () => {
  const trip = it({ id: "trip", start: "2026-12-23", end: "2026-12-25", allDay: true });
  assert.deepEqual(itemDays(trip, tz), { first: "2026-12-23", last: "2026-12-24" });
  assert.deepEqual(groupByDay([trip], tz, "2026-12-21", range).filter((d) => d.items.length).map((d) => d.date), ["2026-12-23", "2026-12-24"]);
});

test("a timed item ending at midnight does not spill into the next day", () => {
  const late = it({ id: "late", start: "2026-12-21T22:00:00+05:30", end: "2026-12-22T00:00:00+05:30" });
  assert.deepEqual(itemDays(late, tz), { first: "2026-12-21", last: "2026-12-21" });
});

test("items outside the range are dropped; busyDays marks only days with items", () => {
  const items = [it({ id: "in", start: "2026-12-24T10:00:00+05:30" }), it({ id: "out", start: "2027-01-05T10:00:00+05:30" })];
  assert.deepEqual([...busyDays(items, tz, range)], ["2026-12-24"]);
});

test("Join: Meet or meeting with a link, from 15 minutes before until the end", () => {
  const start = Date.parse("2026-12-21T10:00:00+05:30");
  const meet = it({ id: "m", start: "2026-12-21T10:00:00+05:30", end: "2026-12-21T10:30:00+05:30", meet: true, joinUrl: "https://meet.google.com/abc" });
  assert.equal(joinVisible(meet, start - 16 * 60_000), false);
  assert.equal(joinVisible(meet, start - 15 * 60_000), true);
  assert.equal(joinVisible(meet, start + 20 * 60_000), true);
  assert.equal(joinVisible(meet, start + 31 * 60_000), false);
  assert.equal(joinVisible({ ...meet, joinUrl: undefined }, start), false);
  assert.equal(joinVisible({ ...meet, meet: false, kind: "event" }, start), false);
  assert.equal(joinVisible({ ...meet, kind: "meeting", meet: false }, start), true);
  assert.equal(joinVisible({ ...meet, declined: true }, start), false);
  assert.equal(joinVisible({ ...meet, allDay: true }, start), false);
});

import { dayStart, weekStart } from "./agenda";
test("dayStart is the local midnight as an instant; weekStart is Monday", () => {
  assert.equal(dayStart("2026-12-21", "Asia/Kolkata"), "2026-12-20T18:30:00.000Z");
  assert.equal(dayStart("2026-12-21", "Europe/London"), "2026-12-21T00:00:00.000Z");
  assert.equal(dayStart("2026-07-01", "America/New_York"), "2026-07-01T04:00:00.000Z");
  assert.equal(weekStart("2026-12-27"), "2026-12-21");
  assert.equal(weekStart("2026-12-21"), "2026-12-21");
});
