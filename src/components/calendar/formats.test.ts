import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDateTime, formatTime } from "@/lib/format";
import { gb, withoutZone } from "./formats";

const hm = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;

test("a calendar in another time zone still shows the same times", () => {
  const person = { language: "en", timeZone: "America/New_York" };
  const at = "2026-12-21T04:30:00Z";
  assert.equal(formatTime(at, withoutZone(person), gb("Asia/Kolkata"), hm), "10:00");
  assert.equal(formatTime(at, withoutZone(person), gb("Europe/London"), hm), "04:30");
  assert.match(formatDateTime(at, withoutZone({ ...person, timeFormat: "12h" }), gb("Asia/Kolkata"), { day: "numeric", month: "short", ...hm }), /21 Dec.*10:00\sam/);
});
