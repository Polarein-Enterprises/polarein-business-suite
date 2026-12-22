import assert from "node:assert/strict";
import { test } from "node:test";
import { moveSeries } from "./series";

const Z = "Asia/Kolkata";
const move = (rule: string, was: string, now: string, moved = now, from = moved) => moveSeries([rule], was, now, from.slice(0, 10), moved.slice(0, 10), Z);

test("one weekday, a month day and an nth weekday follow the new day; the rule's day is the start's day", () => {
  assert.deepEqual(move("RRULE:FREQ=WEEKLY;BYDAY=TH", "2026-12-10T10:00:00", "2026-12-11T10:00:00")!.lines, ["RRULE:FREQ=WEEKLY;BYDAY=FR"]);
  assert.deepEqual(move("RRULE:FREQ=MONTHLY;BYMONTHDAY=10", "2026-12-10T10:00:00", "2026-12-12T10:00:00", "2027-01-12T10:00:00")!, { lines: ["RRULE:FREQ=MONTHLY;BYMONTHDAY=12"], start: "2026-12-12" });
  // 2nd Thursday of the month -> last Friday.
  assert.deepEqual(move("RRULE:FREQ=MONTHLY;BYDAY=2TH", "2026-12-10T10:00:00", "2026-12-30T10:00:00", "2027-01-29T10:00:00")!, { lines: ["RRULE:FREQ=MONTHLY;BYDAY=-1FR"], start: "2026-12-25" });
  assert.deepEqual(move("RRULE:FREQ=DAILY;COUNT=5", "2026-12-10T10:00:00", "2026-12-11T10:00:00")!.lines, ["RRULE:FREQ=DAILY;COUNT=5"]);
});

test("a time change keeps the days; several days can't move to another day without guessing", () => {
  const weekdays = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
  assert.deepEqual(move(weekdays, "2026-12-10T10:00:00", "2026-12-10T11:00:00")!.lines, [weekdays]);
  assert.equal(move(weekdays, "2026-12-10T10:00:00", "2026-12-11T10:00:00"), null);
  assert.equal(move("RRULE:FREQ=MONTHLY;BYSETPOS=1;BYDAY=MO,TU", "2026-12-07T10:00:00", "2026-12-08T10:00:00"), null);
});

test("EXDATE moves to the new day and hour; UNTIL moves with the days", () => {
  const r = moveSeries(["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20270128T043000Z", "EXDATE;TZID=Asia/Kolkata:20261217T100000,20261224T100000"], "2026-12-10T10:00:00", "2026-12-11T15:00:00", "2026-12-17", "2026-12-18", Z)!;
  assert.deepEqual(r.lines, ["RRULE:FREQ=WEEKLY;BYDAY=FR;UNTIL=20270129T182900Z", "EXDATE;TZID=Asia/Kolkata:20261218T150000,20261225T150000"]);
  assert.deepEqual(moveSeries(["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20270128T043000Z", "EXDATE:20261217T043000Z"], "2026-12-10T10:00:00", "2026-12-10", "2026-12-17", "2026-12-17", Z)!.lines, ["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20270128", "EXDATE;VALUE=DATE:20261217"]);
});

test("a timed UNTIL names a day in the series' zone, however often the hour changes", () => {
  const LA = "America/Los_Angeles";
  let until = "UNTIL=20270101T075959Z"; // 31 December, 23:59 there
  for (const [was, now] of [["09:00", "10:00"], ["10:00", "11:00"]]) {
    const r = moveSeries([`RRULE:FREQ=DAILY;${until}`], `2026-12-10T${was}:00`, `2026-12-10T${now}:00`, "2026-12-10", "2026-12-10", LA)!;
    until = r.lines[0].split(";")[1];
    assert.equal(until, "UNTIL=20270101T075900Z");
  }
  // Daily at 02:00 in Kolkata, last on 31 December (30 December in UTC): it must stay.
  assert.deepEqual(move("RRULE:FREQ=DAILY;UNTIL=20261230T203000Z", "2026-12-10T02:00:00", "2026-12-10T03:00:00")!.lines, ["RRULE:FREQ=DAILY;UNTIL=20261231T182900Z"]);
});

test("monthly: a removed date stays removed on the new rule's date in its own month", () => {
  const r = moveSeries(["RRULE:FREQ=MONTHLY;BYDAY=2TU", "EXDATE;TZID=Asia/Kolkata:20260714T100000"], "2026-06-09T10:00:00", "2026-06-10T10:00:00", "2026-06-09", "2026-06-10", Z)!;
  assert.deepEqual(r.lines, ["RRULE:FREQ=MONTHLY;BYDAY=2WE", "EXDATE;TZID=Asia/Kolkata:20260708T100000"]);
  const d = moveSeries(["RRULE:FREQ=MONTHLY;BYMONTHDAY=10", "EXDATE;TZID=Asia/Kolkata:20260310T100000"], "2026-01-10T10:00:00", "2026-01-12T10:00:00", "2026-01-10", "2026-01-12", Z)!;
  assert.equal(d.lines[1], "EXDATE;TZID=Asia/Kolkata:20260312T100000");
});

test("monthly: no guess when the first month lacks the day or the date left its month", () => {
  assert.equal(move("RRULE:FREQ=MONTHLY;BYMONTHDAY=28", "2026-02-28T10:00:00", "2026-03-03T10:00:00", "2026-03-31", "2026-03-28"), null);
  assert.equal(move("RRULE:FREQ=MONTHLY;BYMONTHDAY=31", "2026-01-31T10:00:00", "2026-02-01T10:00:00", "2026-06-01", "2026-05-31"), null);
  assert.equal(move("RRULE:FREQ=MONTHLY", "2026-01-31T10:00:00", "2026-02-01T10:00:00", "2026-06-01", "2026-05-31"), null);
});

test("monthly: UNTIL still reaches the last month's new date", () => {
  const until = (rule: string, was: string, now: string) => move(rule, was, now)!.lines[0].split("UNTIL=")[1];
  // Second Tuesday, July to December, moved to Wednesday 8 July: December's second Wednesday is the 9th, a day later.
  assert.equal(until("RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20261208", "2026-07-14", "2026-07-08"), "20261209");
  assert.equal(until("RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20261208T043000Z", "2026-07-14T10:00:00", "2026-07-08T10:00:00"), "20261209T182900Z");
  // It ended before December's date, so December stays out.
  assert.equal(until("RRULE:FREQ=MONTHLY;BYDAY=2TU;UNTIL=20261201", "2026-07-14", "2026-07-08"), "20261125");
});
