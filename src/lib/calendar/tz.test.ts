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

import { convertWall, itemDay, offsetMinutes, toInstant, wallIn, zoneLabel } from "./zones";

test("zones: Kolkata 15:00 is London 09:30 in winter, 10:30 in summer (DST by name)", () => {
  assert.equal(convertWall("2026-12-21T15:00", "Asia/Kolkata", "Europe/London"), "2026-12-21T09:30");
  assert.equal(convertWall("2026-07-21T15:00", "Asia/Kolkata", "Europe/London"), "2026-07-21T10:30");
});

test("zones: Nepal's 45-minute offset", () => {
  assert.equal(offsetMinutes("Asia/Kathmandu", new Date("2026-12-21T00:00:00Z")), 345);
  assert.equal(convertWall("2026-12-21T15:00", "Asia/Kolkata", "Asia/Kathmandu"), "2026-12-21T15:15");
  assert.equal(zoneLabel("Asia/Kathmandu", new Date("2026-12-21T00:00:00Z")), "GMT +5:45");
  assert.equal(zoneLabel("Asia/Kolkata", new Date("2026-12-21T00:00:00Z")), "IST +5:30");
});

test("zones: an all-day item keeps its date in every zone; a timed one moves with the zone", () => {
  assert.equal(itemDay({ start: "2026-12-25", allDay: true }, "Pacific/Auckland"), "2026-12-25");
  assert.equal(itemDay({ start: "2026-12-25", allDay: true }, "America/Los_Angeles"), "2026-12-25");
  const timed = { start: "2026-12-21T20:00:00Z", allDay: false };
  assert.equal(itemDay(timed, "Asia/Kolkata"), "2026-12-22");
  assert.equal(itemDay(timed, "Europe/London"), "2026-12-21");
});

test("zones: the day clocks change in London keeps a 24-hour distance in instants", () => {
  // London springs forward on 29 Mar 2026: 01:00 GMT becomes 02:00 BST.
  assert.equal(wallIn(new Date("2026-03-29T00:59:00Z"), "Europe/London").time, "00:59");
  assert.equal(wallIn(new Date("2026-03-29T01:00:00Z"), "Europe/London").time, "02:00");
  assert.equal(convertWall("2026-03-29T08:00", "Europe/London", "Asia/Kolkata"), "2026-03-29T12:30");
});

test("zones: a bare grid date is midnight in the person's zone", () => {
  assert.equal(toInstant("2026-12-21", "Asia/Kolkata"), "2026-12-20T18:30:00.000Z");
  assert.equal(toInstant("2026-12-21T00:00:00+05:30", "Asia/Kolkata"), "2026-12-20T18:30:00.000Z");
});

test("isTimeZone is the one check (appearance.ts)", async () => {
  const { isTimeZone, settingsSchema } = await import("../appearance");
  assert.equal(isTimeZone("Europe/London"), true);
  assert.equal(isTimeZone("Mars/Olympus"), false);
  assert.equal(settingsSchema.safeParse({ "general.timezone": "Europe/London" }).success, true);
  assert.equal(settingsSchema.safeParse({ "general.timezone": "Nope" }).success, false);
  assert.equal(settingsSchema.safeParse({ "workspace.timezone": "Asia/Kolkata" }).success, false, "workspace zone is not a person key");
});
