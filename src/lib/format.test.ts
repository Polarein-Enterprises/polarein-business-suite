import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDate, formatDateTime, formatNumber, formatRelative, formatRelativeUnit, formatTime, resolveUserLocale, type UserLocale } from "./format";

const T = "2026-12-05T18:45:30Z"; // 6 Dec, 00:15 in Kolkata
const at = new Date(T);
const NONE: UserLocale = resolveUserLocale({}, {});
const IN = { locale: "en-IN", timeZone: "Asia/Kolkata" };
const GB = { locale: "en-GB", timeZone: "Asia/Kolkata" };
const US = { locale: "en-US", timeZone: "Asia/Kolkata" };
const plain = (s: string) => s.replace(/[\u00a0\u202f\u2009]/g, " ");
const eq = (actual: string, expected: string) => assert.equal(plain(actual), expected);

test("nothing set: the strings format-golden.test.ts records", () => {
  assert.deepEqual(NONE, { language: "en" });
  const medium = { dateStyle: "medium", timeStyle: "short" } as const;
  eq(formatDateTime(at, NONE, US), "Dec 6, 2026, 12:15 AM");
  eq(formatDateTime(at, NONE, US, { dateStyle: "medium", timeStyle: "medium" }), "Dec 6, 2026, 12:15:30 AM");
  eq(formatDateTime(at, NONE, US, { dateStyle: "full", timeStyle: "long" }), "Sunday, December 6, 2026 at 12:15:30 AM GMT+5:30");
  eq(formatDateTime(at, NONE, US, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }), "Dec 6, 12:15 AM");
  eq(formatDate(at, NONE, US, { month: "short", day: "numeric" }), "Dec 6");
  eq(formatDate(at, NONE, US, { weekday: "long", day: "numeric", month: "long" }), "Sunday, December 6");
  eq(formatTime(at, NONE, US), "12:15 AM");
  eq(formatDateTime(at, NONE, IN, medium), "6 Dec 2026, 12:15 am");
  eq(formatDate(at, NONE, IN), "6 Dec 2026");
  eq(formatDate(at, NONE, IN, { dateStyle: "medium" }), "6 Dec 2026");
  eq(formatDate(at, NONE, IN, { month: "long", year: "numeric" }), "December 2026");
  eq(formatDate(at, NONE, IN, { timeZoneName: "short" }), "6/12/2026, IST");
  eq(formatDate(at, NONE, GB, { weekday: "short", day: "numeric", month: "short" }), "Sun 6 Dec");
  eq(formatDate(at, NONE, GB, { weekday: "long", day: "numeric", month: "long", year: "numeric" }), "Sunday, 6 December 2026");
  eq(formatDateTime(at, NONE, GB, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), "6 Dec, 00:15");
  eq(formatTime(at, NONE, GB, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), "00:15");
  eq(formatDateTime(at, NONE, GB, { dateStyle: "full", timeStyle: "short" }), "Sunday, 6 December 2026 at 00:15");
  eq(formatDate(at, NONE, GB, { weekday: "narrow" }), "S");
  eq(formatRelativeUnit(-1, "day", NONE, "en-US"), "yesterday");
  eq(formatRelativeUnit(3, "hour", NONE, "en-US"), "in 3 hours");
});

test("relative time", () => {
  const now = Date.parse("2026-12-22T10:00:00Z");
  const ago = (s: number, loc = NONE) => formatRelative(now - s * 1000, loc, now);
  assert.deepEqual([5, 90, 7200, 3 * 86400, 15 * 86400, 70 * 86400, 800 * 86400, -7200].map((s) => ago(s)), ["Just now", "1 minute ago", "2 hours ago", "3 days ago", "2 weeks ago", "2 months ago", "2 years ago", "in 2 hours"]);
  const hi: UserLocale = { language: "hi" };
  assert.match(ago(7200, hi), /घंटे पहले/);
  assert.equal(ago(5, hi), "अब");
  assert.equal(formatRelative("nonsense", NONE, now), "");
});

test("date and time preferences", () => {
  const dmy: UserLocale = { language: "en", dateFormat: "dmy" };
  eq(formatDate(at, dmy, US), "06/12/2026");
  eq(formatDate(at, { ...dmy, dateFormat: "mdy" }, IN), "12/06/2026");
  eq(formatDate(at, { ...dmy, dateFormat: "ymd" }, IN), "2026-12-06");
  eq(formatDate(at, { ...dmy, dateFormat: "long" }, US), "6 Dec 2026");
  eq(formatDate(at, dmy, GB, { weekday: "short", day: "numeric", month: "short" }), "Sun 06/12");
  eq(formatDate(at, dmy, GB, { month: "long", year: "numeric" }), "December 2026");
  eq(formatDateTime(at, dmy, IN), "06/12/2026, 12:15 am");
  eq(formatDateTime(at, { ...dmy, timeFormat: "24h" }, US), "06/12/2026, 00:15");
  eq(formatDateTime(at, { language: "en", timeFormat: "24h" }, US), "Dec 6, 2026, 00:15");
  eq(formatTime(at, { language: "en", timeFormat: "24h" }, US), "00:15");
  eq(formatTime(at, { language: "en", timeFormat: "12h" }, GB, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), "12:15 am");
  eq(formatTime(at, { language: "en", timeFormat: "24h" }, US, { hour: "numeric", minute: "2-digit", hour12: true }), "00:15");
});

test("a calendar day never moves; wall-clock times print as written", () => {
  for (const timeZone of ["America/New_York", "Asia/Kolkata", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    const loc: UserLocale = { language: "en", timeZone };
    eq(formatDate("2026-12-01", loc, IN), "1 Dec 2026");
    eq(formatDateTime("2026-12-01T17:30", loc, GB), "1 Dec 2026, 17:30");
  }
  assert.equal(formatDate("nonsense", NONE, IN), "");
});

test("daylight saving, both sides of each change", () => {
  const time = (iso: string, timeZone: string) => formatTime(iso, { language: "en", timeZone }, GB, { hour: "2-digit", minute: "2-digit" });
  assert.deepEqual(["2026-03-08T06:59:00Z", "2026-03-08T07:00:00Z"].map((d) => time(d, "America/New_York")), ["01:59", "03:00"]);
  assert.deepEqual(["2026-11-01T05:59:00Z", "2026-11-01T06:00:00Z"].map((d) => time(d, "America/New_York")), ["01:59", "01:00"]);
  assert.deepEqual(["2026-03-29T00:59:00Z", "2026-03-29T01:00:00Z"].map((d) => time(d, "Europe/London")), ["00:59", "02:00"]);
  assert.deepEqual(["2026-10-25T00:59:00Z", "2026-10-25T01:00:00Z"].map((d) => time(d, "Europe/London")), ["01:59", "01:00"]);
});

test("languages and number grouping", () => {
  const hi: UserLocale = { language: "hi" };
  assert.match(formatDate(at, hi, IN), /6 दिस॰ 2026/);
  assert.match(formatDate(at, { ...hi, dateFormat: "long" }, US), /दिस॰/);
  eq(formatDate(at, { language: "en" }, GB), "6 Dec 2026");
  eq(formatNumber(1234567.5, NONE, "en-IN"), "12,34,567.5");
  eq(formatNumber(1234567.5, NONE, "en-US"), "1,234,567.5");
  eq(formatNumber(1234567.5, hi, "en-US"), "1,234,567.5");
  eq(formatNumber(1234567.5, { language: "en", numberLocale: "en-IN" }, "en-US"), "12,34,567.5");
  eq(formatNumber(1234567.5, { language: "en", numberLocale: "de-DE" }, "en-IN"), "1.234.567,5");
  eq(formatNumber(0.456, NONE, "en-IN", { style: "percent", maximumFractionDigits: 1 }), "45.6%");
});

test("resolveUserLocale: person, then workspace, then nothing", () => {
  const ws = { "general.timezone": undefined, "workspace.timezone": "Europe/London", "workspace.language": "hi", "tables.dateFormat": "mdy", "tables.timeFormat": "12h", "tables.weekStart": "sunday", "tables.numberLocale": "en-US" };
  assert.deepEqual(resolveUserLocale(null, ws), { language: "hi", timeZone: "Europe/London", dateFormat: "mdy", timeFormat: "12h", weekStart: "sunday", numberLocale: "en-US" });
  const me = { "general.language": "en", "general.timezone": "America/New_York", "tables.dateFormat": "ymd", "tables.timeFormat": "24h" };
  assert.deepEqual(resolveUserLocale(me, ws), { language: "en", timeZone: "America/New_York", dateFormat: "ymd", timeFormat: "24h", weekStart: "sunday", numberLocale: "en-US" });
  assert.deepEqual(resolveUserLocale({ "general.language": "hi" }, { "workspace.languagesOff": ["hi"] }), { language: "en" });
  const bad = { "general.language": 7, "general.timezone": "Mars/Base", "tables.dateFormat": "nope", "tables.timeFormat": null };
  assert.deepEqual(resolveUserLocale(bad, "junk"), { language: "en" });
});
