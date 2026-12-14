import assert from "node:assert/strict";
import { test } from "node:test";
import { initialSent, isDue, notificationSource, parseRemind, propRemindAt, zonedToUtc } from "./reminders";

test("zonedToUtc: Kolkata has no DST, New York does", () => {
  assert.equal(zonedToUtc("2026-12-15T09:00", "Asia/Kolkata")?.toISOString(), "2026-12-15T03:30:00.000Z");
  assert.equal(zonedToUtc("2026-01-15T09:00", "America/New_York")?.toISOString(), "2026-01-15T14:00:00.000Z"); // EST
  assert.equal(zonedToUtc("2026-07-15T09:00", "America/New_York")?.toISOString(), "2026-07-15T13:00:00.000Z"); // EDT
  assert.equal(zonedToUtc("2026-03-08T02:30", "America/New_York")?.toISOString(), "2026-03-08T07:30:00.000Z"); // skipped hour moves forward
  assert.equal(zonedToUtc("2026-03-08T05:00", "America/New_York")?.toISOString(), "2026-03-08T09:00:00.000Z"); // just after the change
  assert.equal(zonedToUtc("2026-03-29T02:30", "Europe/Berlin")?.toISOString(), "2026-03-29T01:30:00.000Z");
  assert.equal(zonedToUtc("2026-12-15", "UTC")?.toISOString(), "2026-12-15T00:00:00.000Z");
  assert.equal(zonedToUtc("15/12/2026", "UTC"), null);
});

test("propRemindAt: date-only reminds at 9:00 local minus the offset; timed values use their time; ranges use the start", () => {
  assert.equal(propRemindAt("2026-12-15", 0, "Asia/Kolkata")?.toISOString(), "2026-12-15T03:30:00.000Z");
  assert.equal(propRemindAt("2026-12-15", 1440, "Asia/Kolkata")?.toISOString(), "2026-12-14T03:30:00.000Z");
  assert.equal(propRemindAt("2026-12-15T14:00/2026-12-15T15:00", 15, "Asia/Kolkata")?.toISOString(), "2026-12-15T08:15:00.000Z");
  assert.equal(propRemindAt(null, 0, "Asia/Kolkata"), null);
});

test("due-reminder selection is idempotent: fires once, a moved reminder gets a new key", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  const r = { id: "r1", remindAt: new Date("2026-12-15T09:59:00Z"), sentAt: null as Date | null };
  assert.equal(isDue(r, now), true);
  const key = notificationSource(r);
  r.sentAt = now; // what the claiming UPDATE sets
  assert.equal(isDue(r, now), false);
  assert.equal(isDue(r, new Date("2026-12-16T00:00:00Z")), false);
  assert.equal(isDue({ ...r, sentAt: null, remindAt: new Date("2026-12-15T10:01:00Z") }, now), false); // not yet
  assert.equal(notificationSource(r), key); // same reminder, same time: the notification insert is a no-op
  assert.notEqual(notificationSource({ id: "r1", remindAt: new Date("2026-12-16T09:00:00Z") }), key);
});

test("initialSent: a time well in the past is stored as sent, a just-missed one still fires", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  assert.equal(initialSent(new Date("2026-12-14T10:00:00Z"), now), now);
  assert.equal(initialSent(new Date("2026-12-15T09:58:00Z"), now), null);
  assert.equal(initialSent(new Date("2026-12-16T10:00:00Z"), now), null);
});

test("parseRemind understands relative, day + time, bare times and ISO dates (local time)", () => {
  const now = new Date(2026, 11, 14, 15, 0); // Mon 14 Dec 2026, 3:00 PM local
  const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo, d, h, mi).getTime();
  assert.equal(parseRemind("in 1 min", now)?.getTime(), now.getTime() + 60_000);
  assert.equal(parseRemind("in 2 hours", now)?.getTime(), now.getTime() + 7_200_000);
  assert.equal(parseRemind("in 3d", now)?.getTime(), now.getTime() + 3 * 86_400_000);
  assert.equal(parseRemind("tomorrow", now)?.getTime(), at(2026, 11, 15, 9));
  assert.equal(parseRemind("tomorrow at 9:30pm", now)?.getTime(), at(2026, 11, 15, 21, 30));
  assert.equal(parseRemind("today 5pm", now)?.getTime(), at(2026, 11, 14, 17));
  assert.equal(parseRemind("17:45", now)?.getTime(), at(2026, 11, 14, 17, 45));
  assert.equal(parseRemind("9am", now)?.getTime(), at(2026, 11, 15, 9)); // past today: tomorrow
  assert.equal(parseRemind("12 am", now)?.getTime(), at(2026, 11, 15, 0));
  assert.equal(parseRemind("2026-12-20", now)?.getTime(), at(2026, 11, 20, 9));
  assert.equal(parseRemind("2026-12-20 14:30", now)?.getTime(), at(2026, 11, 20, 14, 30));
  for (const bad of ["", "soon", "13pm", "25:00", "2026-02-31", "in min"]) assert.equal(parseRemind(bad, now), null, bad);
});
