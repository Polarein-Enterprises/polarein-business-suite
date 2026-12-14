/* PBS-7.2.18 recurring rows: schedule maths (src/lib/recurrence.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { describeRule, dueValue, madeThrough, nextOccurrence, nthOf, nthWeekday, occurrences, plan, resumeFrom, scheduleSchema, shiftValue, todayIn, type Series } from "./recurrence";

const take = (s: Series, n: number) => {
  const out: string[] = [];
  for (const d of occurrences(s)) if (out.push(d) >= n) break;
  return out;
};

test("every N days", () => {
  assert.deepEqual(take({ rule: { freq: "day", interval: 3 }, start: "2026-12-30" }, 3), ["2026-12-30", "2027-01-02", "2027-01-05"]);
  assert.equal(nextOccurrence({ rule: { freq: "day", interval: 1 }, start: "2026-12-15" }, "2026-12-15"), "2026-12-16");
});

test("weekly on picked weekdays, every 2 weeks", () => {
  // 2026-12-16 is a Wednesday; Mon (0) and Fri (4), every 2 weeks from the start's week.
  const s: Series = { rule: { freq: "week", interval: 2, weekdays: [4, 0] }, start: "2026-12-16" };
  assert.deepEqual(take(s, 4), ["2026-12-18", "2026-12-28", "2027-01-01", "2027-01-11"]);
  // No weekdays: the start's weekday.
  assert.deepEqual(take({ rule: { freq: "week", interval: 1 }, start: "2026-12-16" }, 2), ["2026-12-16", "2026-12-23"]);
});

test("monthly on the 31st falls back to the month's end, then returns to the 31st", () => {
  const s: Series = { rule: { freq: "month", interval: 1, monthly: { by: "day", day: 31 } }, start: "2027-01-31" };
  assert.deepEqual(take(s, 4), ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
  // Leap year February.
  assert.equal(nextOccurrence({ ...s, start: "2028-01-31" }, "2028-01-31"), "2028-02-29");
  // No monthly rule: the start's day of month.
  assert.deepEqual(take({ rule: { freq: "month", interval: 1 }, start: "2026-12-31" }, 3), ["2026-12-31", "2027-01-31", "2027-02-28"]);
});

test("monthly on the 2nd Tuesday, and the last Friday", () => {
  assert.equal(nthWeekday(2027, 0, 2, 1), "2027-01-12");
  assert.deepEqual(nthOf("2027-01-12"), { nth: 2, weekday: 1 });
  const s: Series = { rule: { freq: "month", interval: 1, monthly: { by: "nth", nth: 2, weekday: 1 } }, start: "2027-01-01" };
  assert.deepEqual(take(s, 3), ["2027-01-12", "2027-02-09", "2027-03-09"]);
  assert.deepEqual(take({ rule: { freq: "month", interval: 1, monthly: { by: "nth", nth: -1, weekday: 4 } }, start: "2027-01-01" }, 2), ["2027-01-29", "2027-02-26"]);
  // A 2nd Tuesday before the start in the start's month is skipped.
  assert.equal(nextOccurrence({ ...s, start: "2027-01-13" }, null), "2027-02-09");
});

test("quarterly and yearly", () => {
  assert.deepEqual(take({ rule: { freq: "quarter", interval: 1 }, start: "2026-11-30" }, 3), ["2026-11-30", "2027-02-28", "2027-05-30"]);
  assert.deepEqual(take({ rule: { freq: "year", interval: 1 }, start: "2028-02-29" }, 3), ["2028-02-29", "2029-02-28", "2030-02-28"]);
  assert.deepEqual(take({ rule: { freq: "year", interval: 2 }, start: "2026-12-15" }, 2), ["2026-12-15", "2028-12-15"]);
});

test("end date and end after count", () => {
  const s: Series = { rule: { freq: "day", interval: 1 }, start: "2027-01-01", count: 3 };
  assert.deepEqual([...occurrences(s)], ["2027-01-01", "2027-01-02", "2027-01-03"]);
  assert.equal(nextOccurrence(s, "2027-01-03"), null);
  assert.deepEqual([...occurrences({ rule: { freq: "week", interval: 1 }, start: "2027-01-01", end: "2027-01-20" })], ["2027-01-01", "2027-01-08", "2027-01-15"]);
});

test("time zones: 18:30–23:59 UTC is already the next day in IST", () => {
  assert.equal(todayIn("Asia/Kolkata", new Date("2026-12-31T18:29:59Z")), "2026-12-31");
  assert.equal(todayIn("Asia/Kolkata", new Date("2026-12-31T18:30:00Z")), "2027-01-01");
  assert.equal(todayIn("Asia/Kolkata", new Date("2026-12-31T23:59:00Z")), "2027-01-01");
  // A copy due on 1 Jan is planned at 18:30 UTC on 31 Dec, not before.
  const s: Series = { rule: { freq: "month", interval: 1 }, start: "2027-01-01" };
  assert.deepEqual(plan(s, "2027-01-01", todayIn("Asia/Kolkata", new Date("2026-12-31T18:29:00Z")), 0, new Set()).make, []);
  assert.deepEqual(plan(s, "2027-01-01", todayIn("Asia/Kolkata", new Date("2026-12-31T18:31:00Z")), 0, new Set()).make, ["2027-01-01"]);
});

test("plan: lead days, catch-up, and idempotent with the done set", () => {
  const s: Series = { rule: { freq: "day", interval: 1 }, start: "2027-01-01" };
  // Two days' lead: on 30 Dec the 1 Jan copy is made.
  assert.deepEqual(plan(s, "2027-01-01", "2026-12-30", 2, new Set()), { make: ["2027-01-01"], next: "2027-01-02" });
  // Catch-up after downtime, capped.
  const first = plan(s, "2027-01-01", "2027-01-03", 0, new Set());
  assert.deepEqual(first, { make: ["2027-01-01", "2027-01-02", "2027-01-03"], next: "2027-01-04" });
  assert.equal(plan(s, "2027-01-01", "2027-03-01", 0, new Set(), 5).make.length, 5);
  // A double run (same next, days already made) makes nothing new but still moves next on.
  const again = plan(s, "2027-01-01", "2027-01-03", 0, new Set(first.make));
  assert.deepEqual(again, { make: [], next: "2027-01-04" });
  // Count ends the series: nothing after the 2nd.
  assert.deepEqual(plan({ ...s, count: 2 }, "2027-01-01", "2027-01-10", 0, new Set()), { make: ["2027-01-01", "2027-01-02"], next: null });
});

test("resumeFrom: edits change future copies only", () => {
  const s: Series = { rule: { freq: "day", interval: 1 }, start: "2027-01-01" };
  assert.equal(resumeFrom(s, "2027-01-05", null), "2027-01-05");
  assert.equal(resumeFrom(s, "2027-01-05", "2027-01-07"), "2027-01-08");
  assert.equal(resumeFrom({ ...s, start: "2027-02-01" }, "2027-01-05", null), "2027-02-01");
});

test("due values keep time and range length; sub-items shift", () => {
  assert.equal(dueValue("2026-12-01T09:30", "2027-01-01"), "2027-01-01T09:30");
  assert.equal(dueValue("2026-12-01/2026-12-03", "2027-01-01"), "2027-01-01/2027-01-03");
  assert.equal(dueValue(null, "2027-01-01"), "2027-01-01");
  assert.equal(shiftValue("2026-12-02T10:00", 31), "2027-01-02T10:00");
  assert.equal(shiftValue(5, 31), 5);
});

test("schema and description", () => {
  assert.equal(scheduleSchema.safeParse({ rule: { freq: "day", interval: 1 }, start: "2027-02-30" }).success, false);
  assert.equal(scheduleSchema.safeParse({ rule: { freq: "day", interval: 1 }, start: "2027-02-03", end: "2027-02-01" }).success, false);
  assert.equal(scheduleSchema.parse({ rule: { freq: "day", interval: 1 }, start: "2027-02-03" }).leadDays, 0);
  assert.equal(describeRule({ freq: "week", interval: 2, weekdays: [2, 0] }, "2027-01-01"), "Every 2 weeks on Mon, Wed");
  assert.equal(describeRule({ freq: "month", interval: 1, monthly: { by: "nth", nth: 2, weekday: 1 } }, "2027-01-01"), "Every month on the 2nd Tuesday");
});

test("saving a schedule: the row is its own occurrence, and copies already made are never made again", () => {
  const daily: Series = { rule: { freq: "day", interval: 1 }, start: "2026-12-15" };
  // No due-date column: the row stands for the start day, so the first copy is the day after.
  assert.equal(resumeFrom(daily, "2026-12-15", madeThrough(daily, null, null)), "2026-12-16");
  // A due date on the row wins over the start.
  assert.equal(madeThrough(daily, null, "2026-12-18"), "2026-12-18");
  // Stopped after copies through the 20th, started again on the 17th: picks up on the 21st.
  assert.equal(resumeFrom(daily, "2026-12-17", madeThrough(daily, "2026-12-20", "2026-12-15")), "2026-12-21");
  // Resuming after a pause skips the days missed while paused.
  assert.equal(resumeFrom(daily, "2026-12-30", madeThrough(daily, "2026-12-20", null)), "2026-12-30");
});
