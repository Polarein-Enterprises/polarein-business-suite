import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgendaItem } from "./agenda";
import { buildMyDay, overdueRange } from "./my-day";
import { MAX_RANGE_DAYS } from "./config";

const tz = "Asia/Kolkata";
const today = "2026-12-21";
const row = (id: string, start: string, done: boolean | null | undefined, extra: Partial<AgendaItem> = {}): AgendaItem => ({ id, kind: "table", title: id, start, allDay: true, colour: "orange", done, ...extra });
const ev = (id: string, start: string, end: string): AgendaItem => ({ id, kind: "event", title: id, start, end, allDay: false, colour: "blue" });

test("overdue: before today and not Complete; no Status means today only", () => {
  const r = buildMyDay({
    today, timeZone: tz, undated: [],
    items: [row("late", "2026-12-18", false), row("older", "2026-12-17", false), row("finished", "2026-12-16", true), row("nostatus", "2026-12-15", null), row("unknown", "2026-12-14", undefined), row("due", "2026-12-21", false)],
  });
  assert.deepEqual(r.overdue.map((i) => i.id), ["late", "older"]); // most recent first
  assert.deepEqual(r.today.map((i) => i.id), ["due"]);
});

test("a multi-day row is overdue only after its last day; one spanning today is in Today", () => {
  const r = buildMyDay({ today, timeZone: tz, undated: [], items: [row("span", "2026-12-19", false, { end: "2026-12-22" }), row("over", "2026-12-18", false, { end: "2026-12-21" })] });
  assert.deepEqual(r.today.map((i) => i.id), ["span"]);
  assert.deepEqual(r.overdue.map((i) => i.id), ["over"]);
});

test("Today: all-day first, then timed events, meetings and rows in time order; other days and past events are out", () => {
  const meeting: AgendaItem = { ...ev("call", "2026-12-21T16:00:00+05:30", "2026-12-21T17:00:00+05:30"), kind: "meeting" };
  const timedRow = row("timedrow", "2026-12-21T11:00:00+05:30", false, { allDay: false });
  const r = buildMyDay({
    today, timeZone: tz, undated: [],
    items: [meeting, ev("standup", "2026-12-21T10:00:00+05:30", "2026-12-21T10:30:00+05:30"), timedRow, row("brief", "2026-12-21", false), ev("tomorrow", "2026-12-22T10:00:00+05:30", "2026-12-22T11:00:00+05:30"), ev("gone", "2026-12-20T10:00:00+05:30", "2026-12-20T11:00:00+05:30")],
  });
  assert.deepEqual(r.today.map((i) => i.id), ["brief", "standup", "timedrow", "call"]);
  assert.equal(r.overdue.length, 0);
});

test("the row range for overdue stays inside the 62-day limit", () => {
  const { from, to } = overdueRange(today);
  assert.ok((Date.parse(to) - Date.parse(from)) / 86_400_000 <= MAX_RANGE_DAYS);
});
