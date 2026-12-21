import assert from "node:assert/strict";
import { test } from "node:test";
import { zonedToUtc } from "../reminders";
import { buildCalendarEventPayload, eventMatches, nearestGoogleColour, pushEventId, type PayloadInput } from "./push-payload";

const base: PayloadInput = { sourceId: "s1", rowId: "r1", rowTitle: "Homepage banner", tableName: "Campaigns", mode: "table_and_row", colour: "orange", value: "2026-12-05", timeZone: "Asia/Kolkata", origin: "https://pbs.example.com" };
const build = (o: Partial<PayloadInput> = {}) => buildCalendarEventPayload({ ...base, ...o })!;

test("a date-only value on 5 Dec is an all-day event on 5 Dec (end is exclusive)", () => {
  const { body } = build();
  assert.deepEqual(body.start, { date: "2026-12-05" });
  assert.deepEqual(body.end, { date: "2026-12-06" });
});
test("a 5 to 7 Dec range ends on the 8th", () => {
  const { body } = build({ value: "2026-12-05/2026-12-07" });
  assert.deepEqual([body.start, body.end], [{ date: "2026-12-05" }, { date: "2026-12-08" }]);
});
test("an end field makes the range", () => {
  assert.deepEqual(build({ endValue: "2026-12-07" }).body.end, { date: "2026-12-08" });
});
test("a timed value with no end is 60 minutes, in the calendar's zone", () => {
  const { body } = build({ value: "2026-12-05T14:30" });
  assert.deepEqual(body.start, { dateTime: "2026-12-05T14:30:00", timeZone: "Asia/Kolkata" });
  assert.deepEqual(body.end, { dateTime: "2026-12-05T15:30:00", timeZone: "Asia/Kolkata" });
});
test("a timed range shows start to end", () => {
  const { body } = build({ value: "2026-12-05T14:30/2026-12-05T16:00" });
  assert.equal((body.end as { dateTime: string }).dateTime, "2026-12-05T16:00:00");
});
test("title modes; busy only has no description; empty title is Untitled", () => {
  assert.equal(build().body.summary, "Campaigns: Homepage banner");
  assert.equal(build({ mode: "row_title" }).body.summary, "Homepage banner");
  const busy = build({ mode: "busy_only" }).body;
  assert.equal(busy.summary, "Busy");
  assert.equal("description" in busy, false);
  assert.equal(build({ rowTitle: "  " , mode: "row_title" }).body.summary, "Untitled");
});
test("description: table name, row link, where to edit", () => {
  assert.equal(build().body.description, "Campaigns\nhttps://pbs.example.com/p/r1\nEdit this date in the table. Changes made here are replaced.");
});
test("never guests, never reminders; private properties carry source and row", () => {
  const { body } = build();
  assert.equal("attendees" in body, false);
  assert.deepEqual(body.reminders, { useDefault: false });
  assert.equal(body.guestsCanModify, false);
  assert.deepEqual(body.extendedProperties.private, { polareinSourceId: "s1", polareinRowId: "r1" });
});
test("no date, no payload", () => {
  assert.equal(buildCalendarEventPayload({ ...base, value: undefined }), null);
  assert.equal(buildCalendarEventPayload({ ...base, value: "soon" }), null);
});
test("hash is stable and changes with the title", () => {
  assert.equal(build().hash, build().hash);
  assert.notEqual(build().hash, build({ rowTitle: "Other" }).hash);
});
test("deterministic event id uses only a-v and 0-9; two sources differ", () => {
  assert.match(pushEventId("s1", "r1"), /^[0-9a-f]{64}$/);
  assert.notEqual(pushEventId("s1", "r1"), pushEventId("s2", "r1"));
});
test("nearest Google colour", () => {
  assert.equal(nearestGoogleColour("red"), "11");
  assert.equal(nearestGoogleColour("green"), "10");
});
test("eventMatches: same event matches; edited title, guests or moved time do not", () => {
  const { body } = build({ value: "2026-12-05T14:00", mode: "table_and_row" });
  const g = { ...body, start: { dateTime: "2026-12-05T14:00:00+05:30" }, end: { dateTime: "2026-12-05T15:00:00+05:30" } } as Record<string, unknown>;
  assert.equal(eventMatches(g, body, zonedToUtc), true);
  assert.equal(eventMatches({ ...g, summary: "x" }, body, zonedToUtc), false);
  assert.equal(eventMatches({ ...g, attendees: [{ email: "a@example.com" }] }, body, zonedToUtc), false);
  assert.equal(eventMatches({ ...g, start: { dateTime: "2026-12-05T15:00:00+05:30" } }, body, zonedToUtc), false);
  assert.equal(eventMatches({ ...g, status: "cancelled" }, body, zonedToUtc), false);
});
