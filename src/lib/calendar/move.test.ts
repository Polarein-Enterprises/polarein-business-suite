import assert from "node:assert/strict";
import { test } from "node:test";
import type { MoveInput } from "./contracts";
import { matchesPrevious, MoveError, planMove, pointToIso, spanToItem, wallOf } from "./move";

const WS = "Asia/Kolkata";
const o = { wsTz: WS, canTime: true, hasEnd: true };
const mv = (start: string, end: string | null, allDay: boolean, prev: MoveInput["previous"]): MoveInput => ({ start, end, allDay, previous: prev });
const prevAll = { start: "2026-12-05", end: null, allDay: true };

test("zones: wall time to the viewer's offset and back", () => {
  assert.equal(pointToIso("2026-12-15T14:00", WS, "Asia/Kolkata"), "2026-12-15T14:00:00+05:30");
  assert.equal(pointToIso("2026-12-15T14:00", WS, "Europe/London"), "2026-12-15T08:30:00+00:00");
  assert.equal(wallOf("2026-12-15T08:30:00+00:00", WS), "2026-12-15T14:00");
  assert.equal(pointToIso("2026-12-15", WS, "Europe/London"), "2026-12-15");
});

test("a date-only row drags to another day", () => {
  const r = planMove({ start: "2026-12-05", end: null }, mv("2026-12-08", null, true, prevAll), { ...o, canTime: false, hasEnd: false });
  assert.deepEqual(r, { start: "2026-12-08", end: null });
});

test("date-only field refuses a timed drop", () => {
  assert.throws(() => planMove({ start: "2026-12-05", end: null }, mv("2026-12-08T10:00:00+05:30", null, false, prevAll), { ...o, canTime: false }), (e) => e instanceof MoveError && e.code === "VALIDATION" && /dates only/.test(e.message));
});

test("move keeps the length (all-day range)", () => {
  const r = planMove({ start: "2026-12-05", end: "2026-12-07" }, mv("2026-12-10", "2026-12-13", true, { start: "2026-12-05", end: "2026-12-08", allDay: true }), o);
  assert.deepEqual(r, { start: "2026-12-10", end: "2026-12-12" });
});

test("all-day drop keeps the time of day", () => {
  const r = planMove({ start: "2026-12-05T14:00", end: "2026-12-05T15:30" }, mv("2026-12-09", null, true, prevAll), o);
  assert.deepEqual(r, { start: "2026-12-09T14:00", end: "2026-12-09T15:30" });
});

test("a timed drop writes the new time and keeps the length", () => {
  const prev = { start: "2026-12-05T14:00:00+05:30", end: "2026-12-05T15:30:00+05:30", allDay: false };
  const r = planMove({ start: "2026-12-05T14:00", end: "2026-12-05T15:30" }, mv("2026-12-06T09:00:00+05:30", "2026-12-06T10:30:00+05:30", false, prev), o);
  assert.deepEqual(r, { start: "2026-12-06T09:00", end: "2026-12-06T10:30" });
});

test("resize changes the end only; without an end it is refused", () => {
  const prev = { start: "2026-12-05T14:00:00+05:30", end: "2026-12-05T15:00:00+05:30", allDay: false };
  const r = planMove({ start: "2026-12-05T14:00", end: "2026-12-05T15:00" }, mv(prev.start, "2026-12-05T17:00:00+05:30", false, prev), o);
  assert.deepEqual(r, { start: "2026-12-05T14:00", end: "2026-12-05T17:00" });
  assert.throws(() => planMove({ start: "2026-12-05T14:00", end: null }, mv(prev.start, "2026-12-05T17:00:00+05:30", false, prev), { ...o, hasEnd: false }), MoveError);
  const allDay = planMove({ start: "2026-12-05", end: "2026-12-06" }, mv("2026-12-05", "2026-12-09", true, { start: "2026-12-05", end: "2026-12-07", allDay: true }), o);
  assert.deepEqual(allDay, { start: "2026-12-05", end: "2026-12-08" });
  assert.throws(() => planMove({ start: "2026-12-05", end: "2026-12-06" }, mv("2026-12-05", "2026-12-05", true, { start: "2026-12-05", end: "2026-12-07", allDay: true }), o), MoveError);
});

test("spanToItem: all-day end is exclusive, backwards end dropped, timed without end", () => {
  assert.deepEqual(spanToItem({ start: "2026-12-05", end: "2026-12-07" }, WS, WS), { start: "2026-12-05", end: "2026-12-08", allDay: true });
  assert.deepEqual(spanToItem({ start: "2026-12-05", end: "2026-12-01" }, WS, WS), { start: "2026-12-05", end: undefined, allDay: true });
  assert.deepEqual(spanToItem({ start: "2026-12-05T10:00", end: null }, WS, WS), { start: "2026-12-05T10:00:00+05:30", end: undefined, allDay: false });
});

test("matchesPrevious spots a stale value whatever zone wrote it", () => {
  const cur = spanToItem({ start: "2026-12-05T14:00", end: null }, WS, WS);
  assert.ok(matchesPrevious(cur, { start: "2026-12-05T08:30:00+00:00", end: null, allDay: false }));
  assert.ok(!matchesPrevious(cur, { start: "2026-12-06T08:30:00+00:00", end: null, allDay: false }));
  assert.ok(!matchesPrevious(cur, { start: "2026-12-05", end: null, allDay: true }));
});
