import assert from "node:assert/strict";
import { test } from "node:test";
import { repeatFromRule, repeatRule } from "./repeat";

test("each choice makes one RRULE line from the start date", () => {
  assert.equal(repeatRule("none", "2026-12-21"), undefined);
  assert.deepEqual(repeatRule("day", "2026-12-21"), ["RRULE:FREQ=DAILY"]);
  assert.deepEqual(repeatRule("weekday", "2026-12-21"), ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]);
  assert.deepEqual(repeatRule("week", "2026-12-22"), ["RRULE:FREQ=WEEKLY;BYDAY=TU"]); // 22 Dec 2026 is a Tuesday
  assert.deepEqual(repeatRule("week", "2026-12-27"), ["RRULE:FREQ=WEEKLY;BYDAY=SU"]);
  assert.deepEqual(repeatRule("month", "2026-12-05"), ["RRULE:FREQ=MONTHLY;BYMONTHDAY=5"]);
});

test("a bad date is refused, not guessed", () => {
  assert.throws(() => repeatRule("week", "21/12/2026"));
});

test("a stored rule maps back to its choice, anything else is 'other'", () => {
  assert.equal(repeatFromRule(undefined, "2026-12-22"), "none");
  assert.equal(repeatFromRule(["RRULE:FREQ=WEEKLY;BYDAY=TU"], "2026-12-22"), "week");
  assert.equal(repeatFromRule(["RRULE:FREQ=WEEKLY;BYDAY=TU"], "2026-12-23"), "other"); // a Tuesday rule on a Wednesday start is not "this day"
  assert.equal(repeatFromRule(["RRULE:FREQ=WEEKLY;INTERVAL=2"], "2026-12-22"), "other");
  assert.equal(repeatFromRule(["RRULE:FREQ=DAILY", "EXDATE:20261224"], "2026-12-22"), "day");
});
