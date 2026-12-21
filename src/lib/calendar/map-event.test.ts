import assert from "node:assert/strict";
import { test } from "node:test";
import { mapGoogleEvent, zonedToInstant, type GoogleEvent } from "./map-event";

const ctx = { calendarGoogleId: "me@example.com", calendarTimeZone: "Asia/Kolkata", accessRole: "owner" as const };
const ev = (g: GoogleEvent) => {
  const m = mapGoogleEvent({ id: "e1", etag: '"1"', htmlLink: "https://x/e1", updated: "2026-12-01T10:00:00Z", ...g }, ctx);
  assert.equal(m.kind, "event");
  return m.kind === "event" ? m.row : (undefined as never);
};

test("timed event keeps the instant and its zone", () => {
  const r = ev({ summary: "Standup", start: { dateTime: "2026-12-22T10:00:00+05:30", timeZone: "Asia/Kolkata" }, end: { dateTime: "2026-12-22T10:30:00+05:30" } });
  assert.equal(r.isAllDay, false);
  assert.equal(r.startsAt.toISOString(), "2026-12-22T04:30:00.000Z");
  assert.equal(r.endsAt.toISOString(), "2026-12-22T05:00:00.000Z");
  assert.equal(r.timeZone, "Asia/Kolkata");
  assert.equal(r.startDate, null);
});

test("all-day event: dates as given (end exclusive), instants are local midnight in the calendar zone", () => {
  const r = ev({ start: { date: "2026-12-25" }, end: { date: "2026-12-27" } });
  assert.equal(r.isAllDay, true);
  assert.equal(r.startDate, "2026-12-25");
  assert.equal(r.endDate, "2026-12-27");
  assert.equal(r.startsAt.toISOString(), "2026-12-24T18:30:00.000Z");
  assert.equal(r.endsAt.toISOString(), "2026-12-26T18:30:00.000Z");
  assert.equal(ev({ start: { date: "2026-12-25" } }).endDate, "2026-12-26"); // missing end: one day
});

test("zonedToInstant is DST safe", () => {
  assert.equal(zonedToInstant("2026-07-01", "00:00:00", "Europe/London").toISOString(), "2026-06-30T23:00:00.000Z");
  assert.equal(zonedToInstant("2026-12-01", "00:00:00", "Europe/London").toISOString(), "2026-12-01T00:00:00.000Z");
});

test("my response comes from the self attendee, none without guests", () => {
  assert.equal(ev({ start: { date: "2026-12-25" } }).myResponse, "none");
  const g = { start: { date: "2026-12-25" }, attendees: [{ email: "a@example.com", responseStatus: "declined" }, { email: "me@example.com", self: true, responseStatus: "needsAction" }] };
  assert.equal(ev(g).myResponse, "needs_action");
  assert.equal(ev({ ...g, attendees: [{ email: "me@example.com", self: true, responseStatus: "tentative" }] }).myResponse, "tentative");
  assert.equal(ev({ ...g, attendees: [{ email: "a@example.com", responseStatus: "accepted" }] }).myResponse, "none");
});

test("can_edit: writable calendar and (organizer is me, or guests can modify, or no organizer)", () => {
  const base = { start: { date: "2026-12-25" } };
  assert.equal(ev({ ...base, organizer: { email: "me@example.com", self: true } }).canEdit, true);
  assert.equal(ev({ ...base }).canEdit, true);
  assert.equal(ev({ ...base, organizer: { email: "boss@example.com" } }).canEdit, false);
  assert.equal(ev({ ...base, organizer: { email: "boss@example.com" }, guestsCanModify: true }).canEdit, true);
  assert.equal(ev({ ...base, organizer: { email: "boss@example.com" }, guestsCanModify: true, locked: true }).canEdit, false);
  const ro = mapGoogleEvent({ id: "e2", ...base }, { ...ctx, accessRole: "reader" });
  assert.equal(ro.kind === "event" && ro.row.canEdit, false);
});

test("cancelled event maps to a deletion, even with nothing but its id", () => {
  assert.deepEqual(mapGoogleEvent({ id: "e9", status: "cancelled" }, ctx), { kind: "deleted", googleEventId: "e9" });
  assert.equal(mapGoogleEvent({ status: "confirmed" }, ctx).kind, "skip");
});

test("exception of a series keeps recurring_event_id; conference url; focus time kept", () => {
  const r = ev({ summary: "Focus", eventType: "focusTime", recurringEventId: "series1", iCalUID: "u@google.com", status: "tentative", start: { dateTime: "2026-12-23T09:00:00Z" }, end: { dateTime: "2026-12-23T08:00:00Z" }, conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:1" }, { entryPointType: "video", uri: "https://meet.example/abc" }] } });
  assert.equal(r.recurringEventId, "series1");
  assert.equal(r.title, "Focus");
  assert.equal(r.status, "tentative");
  assert.equal(r.conferenceUrl, "https://meet.example/abc");
  assert.equal(r.endsAt.getTime(), r.startsAt.getTime()); // end before start is clamped
});
