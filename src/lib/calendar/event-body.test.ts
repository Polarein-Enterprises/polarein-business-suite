import assert from "node:assert/strict";
import { test } from "node:test";
import { createBody, createEventSchema, newRequestId, patchBody, patchEventSchema, REQUEST_ID, wallTime } from "./event-body";

const base = { requestId: "abcde12345", calendarId: "7f1d4f4e-5f0b-4c1e-8f3a-2f6d1b2c3d4e", title: "ZZ", start: "2026-12-21T10:00:00+05:30", end: "2026-12-21T10:30:00+05:30", allDay: false };

test("request ids use a to v and 0 to 9", () => {
  assert.match(newRequestId(), REQUEST_ID);
  assert.equal(createEventSchema.safeParse({ ...base, requestId: "xyz" }).success, false); // too short and outside a-v
});

test("create body sends wall time plus the zone name, the id, guests, rule and Meet; never sendUpdates", () => {
  const i = createEventSchema.parse({ ...base, guests: ["A@x.com", "a@x.com", "b@x.com"], addMeet: true, repeat: "week" });
  const b = createBody(i, "Asia/Kolkata") as Record<string, any>;
  assert.equal(b.id, "abcde12345");
  assert.deepEqual(b.start, { dateTime: "2026-12-21T10:00:00", timeZone: "Asia/Kolkata" });
  assert.deepEqual(b.attendees, [{ email: "a@x.com" }, { email: "b@x.com" }]);
  assert.deepEqual(b.recurrence, ["RRULE:FREQ=WEEKLY;BYDAY=MO"]);
  assert.equal(b.conferenceData.createRequest.requestId, "abcde12345");
  assert.equal("sendUpdates" in b, false);
});

test("all-day uses dates; end must follow start; 100 guests at most", () => {
  const i = createEventSchema.parse({ ...base, allDay: true, start: "2026-12-21", end: "2026-12-22" });
  assert.deepEqual((createBody(i, "UTC") as any).end, { date: "2026-12-22" });
  assert.equal(createEventSchema.safeParse({ ...base, end: base.start }).success, false);
  assert.equal(createEventSchema.safeParse({ ...base, guests: Array.from({ length: 101 }, (_, n) => `g${n}@x.com`) }).success, false);
  assert.equal(createEventSchema.safeParse({ ...base, guests: Array.from({ length: 100 }, (_, n) => `g${n}@x.com`) }).success, true);
  assert.equal(createEventSchema.safeParse({ ...base, guests: ["nope"] }).success, false);
});

test("patch body holds changed fields only", () => {
  const cur = { title: "A", description: null, location: null, guests: ["a@x.com"], allDay: false, start: base.start, end: base.end };
  const p = patchEventSchema.parse({ title: "A", location: "Room", guests: ["a@x.com"], when: { allDay: false, start: "2026-12-21T04:30:00Z", end: "2026-12-21T05:00:00Z" } });
  assert.deepEqual(patchBody(p, cur, "Asia/Kolkata", "abcde12345"), { location: "Room" }); // same instants written in another offset are not a change
  assert.deepEqual(patchBody(patchEventSchema.parse({ title: "B" }), cur, "UTC", "abcde12345"), { summary: "B" });
});

test("wallTime follows the zone", () => {
  assert.equal(wallTime("2026-12-21T04:30:00Z", "Asia/Kolkata"), "2026-12-21T10:00:00");
});
