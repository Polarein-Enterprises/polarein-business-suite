import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIcs } from "./ics";

test("ics: one event, escaped text, join link, no attendees", () => {
  const s = buildIcs({ id: "abc", title: "Scrum; the, daily", startsAt: new Date("2026-12-17T04:30:00Z"), endsAt: new Date("2026-12-17T05:00:00Z"), joinUrl: "https://meet.jit.si/x", location: null, agenda: "One\nTwo", cancelled: false, appUrl: "http://pbs" }, new Date("2026-12-16T00:00:00Z"));
  assert.match(s, /^BEGIN:VCALENDAR\r\n/);
  assert.match(s, /DTSTART:20261217T043000Z\r\n/);
  assert.match(s, /SUMMARY:Scrum\\; the\\, daily\r\n/);
  assert.match(s, /LOCATION:https:\/\/meet.jit.si\/x/);
  assert.ok(!/ATTENDEE/.test(s));
  assert.ok(s.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
});

test("buildIcs escapes semicolons and commas in text", () => {
  const out = buildIcs({ id: "x", title: "A; B, C", startsAt: new Date(0), endsAt: null, joinUrl: null, location: null, agenda: "one; two", cancelled: false, appUrl: "http://x" });
  assert.match(out, /SUMMARY:A\\; B\\, C/);
  assert.match(out, /one\\; two/);
});
