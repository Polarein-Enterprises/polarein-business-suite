import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultWeek, findFreeSlots } from "./slots";

const utc = (s: string) => Date.parse(s);
const person = (busy: { start: number; end: number }[] | null = [], tz = "UTC", hours = defaultWeek()) => ({ busy, hours, timeZone: tz });
// Monday 21 Dec 2026
const from = utc("2026-12-21T00:00:00Z");

test("slots are in working hours, 15-minute steps, earliest first, at most five", () => {
  const r = findFreeSlots({ from, now: from, durationMin: 30, people: [person()] });
  assert.equal(r.length, 5);
  assert.equal(new Date(r[0].start).toISOString(), "2026-12-21T10:00:00.000Z");
  assert.equal(new Date(r[1].start).toISOString(), "2026-12-21T10:15:00.000Z");
});

test("busy blocks of any person remove slots; an unknown person never blocks", () => {
  const busy = [{ start: utc("2026-12-21T10:00:00Z"), end: utc("2026-12-21T11:00:00Z") }];
  const r = findFreeSlots({ from, now: from, durationMin: 30, people: [person(), person(busy), person(null)] });
  assert.equal(new Date(r[0].start).toISOString(), "2026-12-21T11:00:00.000Z");
});

test("never in the past", () => {
  const r = findFreeSlots({ from, now: utc("2026-12-21T12:07:00Z"), durationMin: 30, people: [person()] });
  assert.equal(new Date(r[0].start).toISOString(), "2026-12-21T12:15:00.000Z");
});

test("everyone's own working hours apply in their own zone", () => {
  // 10:00-18:30 in Kolkata (UTC+5:30) is 04:30-13:00 UTC; London is 10:00-18:30 UTC: the overlap starts at 10:00 UTC and ends 13:00.
  const r = findFreeSlots({ from, now: from, durationMin: 60, people: [person([], "UTC"), person([], "Asia/Kolkata")], limit: 100 });
  assert.equal(new Date(r[0].start).toISOString(), "2026-12-21T10:00:00.000Z");
  assert.equal(new Date(r.filter((s) => s.start < utc("2026-12-22T00:00:00Z")).at(-1)!.end).toISOString(), "2026-12-21T13:00:00.000Z");
});

test("a slot may not run past the end of the day; weekends are off; nothing free gives an empty list", () => {
  const sat = utc("2026-12-26T00:00:00Z");
  assert.deepEqual(findFreeSlots({ from: sat, now: sat, durationMin: 30, people: [person()], days: 2 }), []);
  const r = findFreeSlots({ from, now: from, durationMin: 30, people: [person()], limit: 100, days: 1 });
  assert.equal(new Date(r.at(-1)!.end).toISOString(), "2026-12-21T18:30:00.000Z");
  const all = [{ start: from, end: from + 8 * 86_400_000 }];
  assert.deepEqual(findFreeSlots({ from, now: from, durationMin: 30, people: [person(all)] }), []);
});
