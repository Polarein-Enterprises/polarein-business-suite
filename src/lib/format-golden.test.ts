/*
 * 7.8 phase 1: what dates, times and numbers look like TODAY for a person with nothing set. Phase 2d (src/lib/format.ts) and the
 * phase 19 sweep must keep every string here. Node fixes the default locale at start, so the parent test runs this file again in a
 * child with TZ=Asia/Kolkata and LC_ALL=en_US.UTF-8 (same answers on CI and on a Mac in any locale); the clock is mocked.
 * Narrow and no-break spaces are written as plain spaces. A legitimate new helper is added to golden(); print the object with
 * PBS_GOLDEN_PRINT=1. No database.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mock, test } from "node:test";

const NOW = new Date("2026-12-22T10:00:00Z"); // Tue 22 Dec 2026, 15:30 in Kolkata
const T = "2026-12-05T18:45:30Z"; // already 6 Dec, 00:15 in Kolkata
const at = new Date(T);
const IST = "Asia/Kolkata";
const NY = "America/New_York";

function golden() {
  const req = createRequire(`${process.cwd()}/src/lib/x.ts`);
  const f = req.resolve("server-only");
  req.cache[f] = { id: f, filename: f, loaded: true, exports: {} } as never;
  const load = <M,>(p: string) => req(`${process.cwd()}/src/${p}`) as M;
  const num = load<typeof import("./number-format")>("lib/number-format");
  const team = load<typeof import("./teamspace")>("lib/teamspace");
  const embeds = load<typeof import("./embeds")>("lib/embeds");
  const proof = load<typeof import("./proof")>("lib/proof");
  const hub = load<typeof import("./home-hub")>("lib/home-hub");
  const reminders = load<typeof import("./reminders")>("lib/reminders");
  const recurrence = load<typeof import("./recurrence")>("lib/recurrence");
  const buttons = load<typeof import("./buttons")>("lib/buttons");
  const orgLife = load<typeof import("./org-lifecycle")>("lib/org-lifecycle");
  const zones = load<typeof import("./calendar/zones")>("lib/calendar/zones");
  const calViews = load<typeof import("./views/calendar")>("lib/views/calendar");
  const reg = load<typeof import("./props/registry")>("lib/props/registry");
  const more = load<typeof import("./props/more")>("lib/props/more");
  const fx = load<typeof import("./formula/functions")>("lib/formula/functions");
  const transcript = load<typeof import("./meetings/transcript")>("lib/meetings/transcript");
  const notes = load<typeof import("./meetings/notes-page")>("lib/meetings/notes-page");
  const tmpl = load<typeof import("./meetings/templates")>("lib/meetings/templates");
  const invite = load<typeof import("../server/meetings/invite")>("server/meetings/invite");
  const push = load<typeof import("../server/calendar/push")>("server/calendar/push");
  const sections = load<typeof import("../components/meetings/list/sections")>("components/meetings/list/sections");
  const group = load<typeof import("../components/meetings/list/group")>("components/meetings/list/group");
  const shared = load<typeof import("../components/meetings/meeting/shared")>("components/meetings/meeting/shared");
  const agenda = load<typeof import("../components/calendar/AgendaList")>("components/calendar/AgendaList");
  const charts = load<typeof import("../components/charts/shared")>("components/charts/shared");

  const day = (d: string) => new Date(`${d}T09:00:00Z`);
  const row = (status: string, heldAt: string, scheduledEnd: string | null, recordedMs = 0) => ({ id: "x", status, heldAt, scheduledEnd, recordedMs }) as never;
  const dates = ["2026-12-22", "2026-12-23", "2026-12-21", "2026-12-01", "2027-03-04"];
  // The inline toLocale*/Intl calls inside screens have no export to call, so each distinct (locale, options) shape is pinned here.
  const shape = (locale: string | undefined, o: Intl.DateTimeFormatOptions, zone = IST) => new Intl.DateTimeFormat(locale, { timeZone: zone, ...o }).format(at);
  const medium = { dateStyle: "medium", timeStyle: "short" } as const;
  const dmy = { day: "numeric", month: "short", year: "numeric" } as const;

  return {
    numbers: [
      num.formatNumber(1234567.891),
      num.formatNumber(1234567.891, { kind: "number_commas" } as never),
      num.formatNumber(1234567.891, { kind: "number_commas", grouping: "international" } as never),
      num.formatNumber(1234567.8, { kind: "currency" } as never),
      num.formatNumber(1234567.8, { kind: "currency", currency: "USD", grouping: "international" } as never),
      num.formatNumber(0.4567, { kind: "percent" } as never),
      num.formatNumber(5, { kind: "number", decimals: 2 } as never),
      num.formatNumber(Infinity),
      num.formatDuration(450),
      num.formatDuration(-6075),
      charts.fmt(1234567.891),
      charts.fmt(null),
      (1234567).toLocaleString(),
      (1234567).toLocaleString("en-IN"),
    ],
    clocks: [embeds.formatTime(3725), embeds.formatTime(65), proof.formatTime(65_400), transcript.clock(3_725_000), transcript.clock(65_000), more.formatTime("00:05", true), more.formatTime("17:30", false), more.formatTime("17:30", true)],
    teamspace: [
      team.formatDay("2026-12-01"),
      team.formatDateRange("2026-12-01", null),
      team.formatDateRange(null, null),
      ...[5, 90, 7200, 3 * 86400, 15 * 86400, 70 * 86400, 800 * 86400, -7200].map((s) => team.timeAgo(new Date(NOW.getTime() - s * 1000))),
    ],
    hub: dates.map((d) => hub.dateLabel(d, "2026-12-22")),
    reminders: ["2026-12-22T11:00:00Z", "2026-12-23T03:30:00Z", "2026-12-21T03:30:00Z", "2026-12-01T03:30:00Z", "2027-03-04T03:30:00Z", ""].map((d) => reminders.remindLabel(d)),
    rules: [
      recurrence.formatDay("2026-12-01"),
      recurrence.describeRule({ freq: "week", interval: 1, weekdays: [0, 2] }, "2026-12-21"),
      recurrence.describeRule({ freq: "month", interval: 2 }, "2026-12-21"),
      recurrence.describeRule({ freq: "year", interval: 1 }, "2026-12-21"),
      buttons.monthCandidates("2026-12-22").shortLabel,
      buttons.monthCandidates("2026-12-22").longLabel,
      orgLife.deletesOn(T),
    ],
    zones: [zones.zoneLabel(IST, NOW), zones.zoneLabel(NY, NOW), zones.zoneLabel("Asia/Kathmandu", NOW), zones.offsetText(-480)],
    views: [calViews.formatMonthHeading("2026-12"), calViews.formatDayNumber("2026-12-05"), calViews.formatShortDay("2026-12-05")],
    // A due date is a calendar day: it prints as written, whatever the zone (GP-13's 1 Dec case).
    cells: [
      reg.formatDate("2026-12-01"),
      reg.formatDate("2026-12-01/2026-12-03"),
      reg.formatDate("2026-12-01T17:30"),
      reg.formatDate("2026-12-01T17:30", { time: "12h" }),
      reg.formatDate("2026-12-01T17:30", { time: "24h" }),
      reg.formatDate("2026-12-01T17:30", { time: "none" }),
      ...(["dmy", "mdy", "ymd", "month"] as const).map((format) => reg.formatDate("2026-12-01", { format })),
      ...["2026-12-22", "2026-12-23", "2026-12-18", "2026-11-01"].map((d) => reg.formatDate(d, { format: "relative" }, NOW, "Asia/Kolkata")),
      reg.formatDate("nonsense"),
      reg.formatTimestamp(T),
      reg.formatTimestamp(T, { time: "24h" }),
      reg.TIME_ZONE,
      more.formatCurrency({ code: "INR" } as never, 1234567.5),
      more.formatCurrency({ code: "USD", decimals: 0 } as never, 1234567.5),
    ],
    formula: [fx.formatDate(at.getTime(), "dddd, MMMM Do YYYY h:mm A"), fx.formatDate(at.getTime(), "DD/MM/YY HH:mm:ss ddd MMM M D [at] a")],
    meetings: [
      notes.dayLabel(at, IST),
      notes.dayLabel(at, NY),
      tmpl.dateParts(at, IST),
      tmpl.displayTitle("", at),
      tmpl.titleFromPattern("{date} {time} {template}", { template: "Standup", at, timeZone: IST }),
      invite.whenText(at, new Date(at.getTime() + 3_600_000), IST),
      invite.whenText(at, new Date(at.getTime() + 26 * 3_600_000), NY),
      push.whenLabel({ start: { date: "2026-12-01" }, end: { date: "2026-12-04" } }),
      push.whenLabel({ start: { dateTime: "2026-12-01T17:30:00+05:30" }, end: { dateTime: "2026-12-01T18:00:00+05:30" } }),
      ...[...dates, "2025-01-09"].map((d) => sections.dayLabel(day(d), IST)),
      sections.timeText(row("scheduled", T, "2026-12-05T20:00:30Z"), IST),
      sections.timeText(row("ready", T, null, 42 * 60_000), IST),
      ...["2026-12-22", "2026-12-21", "2026-12-20", "2026-11-05", "2025-11-05"].map((d) => group.groupLabel(day(d), IST)),
      group.dayKey(at, IST),
      group.duration(30_000),
      group.duration(65 * 60_000),
      shared.fmtDate(T, IST),
      shared.fmtTime(T, IST),
      shared.fmtTime(T, NY),
      agenda.dayLabel("2026-12-01"),
    ],
    shapes: [
      // en default (the browser's locale): sessions, push devices, share, drive, history, analytics, hub, inbox, search, public page
      shape(undefined, medium),
      shape(undefined, { dateStyle: "medium", timeStyle: "medium" }),
      shape(undefined, { dateStyle: "medium" }),
      shape(undefined, { dateStyle: "full", timeStyle: "long" }),
      shape(undefined, dmy),
      shape(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
      shape(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
      shape(undefined, { month: "short", day: "numeric" }),
      shape(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" }),
      shape(undefined, { weekday: "long", day: "numeric", month: "long" }),
      shape(undefined, { hour: "numeric", minute: "2-digit" }),
      // en-IN: trash, teamspace pages, proof, templates, people, settings, date picker, meeting zone
      shape("en-IN", medium),
      shape("en-IN", { dateStyle: "medium" }),
      shape("en-IN", dmy),
      shape("en-IN", { month: "long", year: "numeric" }),
      shape("en-IN", { timeZoneName: "short" }),
      // en-GB: calendar, meetings, mail
      shape("en-GB", { weekday: "short", day: "numeric", month: "short" }),
      shape("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }),
      shape("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }),
      shape("en-GB", { weekday: "long", day: "numeric", month: "short" }),
      shape("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
      shape("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
      shape("en-GB", { dateStyle: "full", timeStyle: "short" }),
      shape("en-GB", { month: "long", year: "numeric" }),
      shape("en-GB", { weekday: "narrow" }),
      new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-1, "day"),
      new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(3, "hour"),
    ],
  };
}

const clean = <V,>(v: V): V => JSON.parse(JSON.stringify(v).replace(/[\u00a0\u202f\u2009]/g, " "));

const EXPECTED: ReturnType<typeof golden> = {
  numbers: [
    "1234567.891",
    "12,34,567.891",
    "1,234,567.891",
    "₹12,34,567.8",
    "$1,234,567.8",
    "45.67%",
    "5.00",
    "",
    "07:30",
    "-101:15",
    "1,234,567.89",
    "–",
    "1,234,567",
    "12,34,567",
  ],
  clocks: [
    "1:02:05",
    "1:05",
    "1:05",
    "1:02:05",
    "1:05",
    "12:05 AM",
    "17:30",
    "5:30 PM",
  ],
  teamspace: [
    "1 Dec 2026",
    "1 Dec 2026 → Not set",
    null,
    "Just now",
    "1 minute ago",
    "2 hours ago",
    "3 days ago",
    "2 weeks ago",
    "2 months ago",
    "2 years ago",
    "in 2 hours",
  ],
  hub: [
    "Today",
    "Tomorrow",
    "Yesterday",
    "Tue 1 Dec",
    "Thu, 4 Mar 2027",
  ],
  reminders: [
    "Today 4:30 PM",
    "Tomorrow 9:00 AM",
    "Yesterday 9:00 AM",
    "Dec 1 9:00 AM",
    "Mar 4, 2027 9:00 AM",
    "Pick a time",
  ],
  rules: [
    "1 Dec 2026",
    "Every week on Mon, Wed",
    "Every 2 months on the 21st",
    "Every year on 21 Dec",
    "Dec 2026",
    "December 2026",
    "13 December 2026",
  ],
  zones: [
    "IST +5:30",
    "EST -5:00",
    "GMT +5:45",
    "-8:00",
  ],
  views: [
    "December 2026",
    "5",
    "05 Dec 2026",
  ],
  cells: [
    "1 Dec 2026",
    "1 Dec 2026 → 3 Dec 2026",
    "1 Dec 2026",
    "1 Dec 2026 5:30 PM",
    "1 Dec 2026 17:30",
    "1 Dec 2026",
    "01/12/2026",
    "12/01/2026",
    "2026/12/01",
    "Dec 2026",
    "Today",
    "Tomorrow",
    "4 days ago",
    "1 Nov 2026",
    "",
    "6 Dec 2026 12:15 AM",
    "6 Dec 2026 00:15",
    "Asia/Kolkata",
    "₹12,34,567.50",
    "$12,34,568",
  ],
  formula: [
    "Saturday, December 5th 2026 6:45 PM",
    "05/12/26 18:45:30 Sat Dec 12 5 at pm",
  ],
  meetings: [
    "Dec 6, 2026",
    "Dec 5, 2026",
    {"date":"6 Dec","time":"00:15"},
    "Untitled meeting, 6 Dec",
    "6 Dec 00:15 Standup",
    "Sun 6 Dec 2026, 00:15–01:15 (GMT+5:30)",
    "Sat 5 Dec 2026, 13:45–15:45 (GMT-5)",
    "All day · 1 Dec – 3 Dec",
    "17:30 · 1 Dec",
    "Today",
    "Tomorrow",
    "Yesterday",
    "Tue 1 Dec",
    "Thu 4 Mar 2027",
    "Thu 9 Jan 2025",
    "00:15 – 01:30 · 1 h 15 min",
    "00:15 · 42 min",
    "Today",
    "Yesterday",
    "December",
    "November",
    "November 2025",
    "2026-12-06",
    "1 min",
    "1 h 5 min",
    "6 Dec 2026",
    "00:15",
    "13:45",
    "Tue 1 Dec",
  ],
  shapes: [
    "Dec 6, 2026, 12:15 AM",
    "Dec 6, 2026, 12:15:30 AM",
    "Dec 6, 2026",
    "Sunday, December 6, 2026 at 12:15:30 AM GMT+5:30",
    "Dec 6, 2026",
    "Dec 6, 12:15 AM",
    "Dec 6, 12:15 AM",
    "Dec 6",
    "Sun, Dec 6, 2026",
    "Sunday, December 6",
    "12:15 AM",
    "6 Dec 2026, 12:15 am",
    "6 Dec 2026",
    "6 Dec 2026",
    "December 2026",
    "6/12/2026, IST",
    "Sun 6 Dec",
    "Sun, 6 Dec 2026",
    "Sunday, 6 December 2026",
    "Sunday 6 Dec",
    "6 Dec, 00:15",
    "00:15",
    "Sunday, 6 December 2026 at 00:15",
    "December 2026",
    "S",
    "yesterday",
    "in 3 hours",
  ],
};

if (process.env.PBS_GOLDEN_CHILD) {
  test("golden strings", () => {
    mock.timers.enable({ apis: ["Date"], now: NOW });
    const actual = clean(golden());
    if (process.env.PBS_GOLDEN_PRINT) return void console.log(JSON.stringify(actual));
    for (const k of Object.keys(actual) as (keyof typeof actual)[]) assert.deepEqual(actual[k], EXPECTED[k], k);
    assert.deepEqual(Object.keys(actual), Object.keys(EXPECTED));
  });
} else {
  test("today's date, time and number strings are unchanged (no preference set)", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, PBS_GOLDEN_CHILD: "1", TZ: IST, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--import", "tsx", `${process.cwd()}/src/lib/format-golden.test.ts`], { env, encoding: "utf8" });
    if (process.env.PBS_GOLDEN_PRINT) console.log(r.stdout);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });
}
