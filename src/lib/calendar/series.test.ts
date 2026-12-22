import assert from "node:assert/strict";
import { test } from "node:test";
import { moveSeries } from "./series";

const Z = "Asia/Kolkata";
const move = (rule: string, was: string, now: string, moved = now) => moveSeries([rule], was, now, moved.slice(0, 10), Z);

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
  const r = moveSeries(["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20270128T043000Z", "EXDATE;TZID=Asia/Kolkata:20261217T100000,20261224T100000"], "2026-12-10T10:00:00", "2026-12-11T15:00:00", "2026-12-18", Z)!;
  assert.deepEqual(r.lines, ["RRULE:FREQ=WEEKLY;BYDAY=FR;UNTIL=20270129T182900Z", "EXDATE;TZID=Asia/Kolkata:20261218T150000,20261225T150000"]);
  assert.deepEqual(moveSeries(["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20270128T043000Z", "EXDATE:20261217T043000Z"], "2026-12-10T10:00:00", "2026-12-10", "2026-12-17", Z)!.lines, ["RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20270128", "EXDATE;VALUE=DATE:20261217"]);
});
