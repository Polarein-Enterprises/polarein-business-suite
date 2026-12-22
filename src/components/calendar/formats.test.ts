import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDateTime, formatTime } from "@/lib/format";
import { gb, gridClock, slotMinutes, withoutZone } from "./formats";

const hm = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;

test("a calendar in another time zone still shows the same times", () => {
  const person = { language: "en", timeZone: "America/New_York" };
  const at = "2026-12-21T04:30:00Z";
  assert.equal(formatTime(at, withoutZone(person), gb("Asia/Kolkata"), hm), "10:00");
  assert.equal(formatTime(at, withoutZone(person), gb("Europe/London"), hm), "04:30");
  assert.match(formatDateTime(at, withoutZone({ ...person, timeFormat: "12h" }), gb("Asia/Kolkata"), { day: "numeric", month: "short", ...hm }), /21 Dec.*10:00\sam/);
});

test("the grid keeps its clock until somebody chooses one", () => {
  const none = gridClock({ language: "en" });
  assert.deepEqual(none.eventTimeFormat, { hour: "2-digit", minute: "2-digit", hour12: false });
  assert.deepEqual(none.slotHeaderFormat, { hour: "numeric", hour12: true });
  assert.equal(none.zoneHour("13:30"), "1:30 PM");
  assert.equal(gridClock({ language: "en", timeFormat: "24h" }).zoneHour("13:30"), "13:30");
  assert.deepEqual([slotMinutes("12 AM"), slotMinutes("1 PM"), slotMinutes("22:00"), slotMinutes("7")], [0, 780, 1320, null]);
});
