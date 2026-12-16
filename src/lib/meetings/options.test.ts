import assert from "node:assert/strict";
import { test } from "node:test";
import { zonedToUtc } from "../reminders";
import { occurrenceStarts, optionsSchema, recurrenceSchema } from "./options";

const toUtc = (d: string, t: string, z: string) => zonedToUtc(`${d}T${t}`, z);

test("weekly repeat keeps the wall-clock time across the time zone", () => {
  const first = new Date("2026-12-21T04:30:00Z"); // 10:00 in Kolkata, a Monday
  const r = recurrenceSchema.parse({ freq: "week", count: 3 });
  const s = occurrenceStarts(first, "Asia/Kolkata", r, toUtc);
  assert.deepEqual(s.map((d) => d.toISOString()), ["2026-12-21T04:30:00.000Z", "2026-12-28T04:30:00.000Z", "2027-01-04T04:30:00.000Z"]);
});

test("daily every 2 and monthly", () => {
  const first = new Date("2026-12-31T04:30:00Z");
  assert.equal(occurrenceStarts(first, "Asia/Kolkata", recurrenceSchema.parse({ freq: "day", interval: 2, count: 2 }), toUtc)[1].toISOString(), "2027-01-02T04:30:00.000Z");
  assert.equal(occurrenceStarts(first, "Asia/Kolkata", recurrenceSchema.parse({ freq: "month", count: 2 }), toUtc)[1].toISOString(), "2027-01-31T04:30:00.000Z");
});

test("limits: repeat count and reminder list", () => {
  assert.equal(recurrenceSchema.safeParse({ freq: "day", count: 27 }).success, false);
  assert.equal(recurrenceSchema.safeParse({ freq: "day", count: 1 }).success, false);
  assert.equal(optionsSchema.safeParse({ reminderMinutes: 7 }).success, false);
  assert.equal(optionsSchema.safeParse({ reminderMinutes: 15, waitingRoom: true }).success, true);
});
