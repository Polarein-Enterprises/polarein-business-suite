import assert from "node:assert/strict";
import { test } from "node:test";
import { pollMinutes } from "./config";
import { resolveTimezone } from "./tz";

test("resolveTimezone: the person's zone wins, else the workspace zone, never the browser's", () => {
  assert.equal(resolveTimezone("Europe/London", "Asia/Kolkata"), "Europe/London");
  assert.equal(resolveTimezone(undefined, "Asia/Kolkata"), "Asia/Kolkata");
  assert.equal(resolveTimezone("", "Asia/Kolkata"), "Asia/Kolkata");
  assert.equal(resolveTimezone(" Asia/Kathmandu ", "Asia/Kolkata"), "Asia/Kathmandu");
});

test("resolveTimezone: an unusable stored value falls back to the workspace zone", () => {
  assert.equal(resolveTimezone("Mars/Olympus", "Asia/Kolkata"), "Asia/Kolkata");
  assert.equal(resolveTimezone(42, "Europe/London"), "Europe/London");
  assert.equal(resolveTimezone(null, "Europe/London"), "Europe/London");
});

test("pollMinutes: env value, default 3 when unset or unusable", () => {
  assert.equal(pollMinutes({}), 3);
  assert.equal(pollMinutes({ CALENDAR_POLL_MINUTES: "5" }), 5);
  assert.equal(pollMinutes({ CALENDAR_POLL_MINUTES: "0" }), 3);
  assert.equal(pollMinutes({ CALENDAR_POLL_MINUTES: "abc" }), 3);
});
