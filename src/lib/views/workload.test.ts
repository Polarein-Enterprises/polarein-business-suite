import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop, Row } from "@/lib/props/types";
import { applyView, type ViewCtx } from "./apply";
import { defaultSpec, readViewSpec, validateViewSpec } from "./spec";
import { timelineProps } from "./calendar";
import { bucketWorkload, pinViewDates, resolveWorkload, workloadColumns } from "./workload";

const p = (part: Pick<Prop, "id" | "name" | "type"> & Partial<Prop>): Prop => ({ options: [], config: {}, description: null, ...part });
const props: Prop[] = [
  p({ id: "title", name: "Task", type: "title" }),
  p({ id: "who", name: "Owner", type: "person" }),
  p({ id: "due", name: "Due", type: "date" }),
  p({ id: "hrs", name: "Hours", type: "number" }),
  p({ id: "est", name: "Estimate", type: "duration" }),
  p({ id: "made", name: "Created", type: "created_time" }),
  p({
    id: "st",
    name: "Status",
    type: "status",
    options: [
      { id: "todo", name: "To do", color: "gray", group: "todo" },
      { id: "doing", name: "Doing", color: "blue", group: "in_progress" },
      { id: "done", name: "Done", color: "green", group: "complete" },
    ],
  }),
];
let n = 0;
const row = (props: Row["props"], createdAt = "2026-12-14T00:00:00Z"): Row => ({
  id: `r${++n}`,
  title: `Row ${n}`,
  props,
  computed: {},
  meta: { createdAt, createdBy: "u1", editedAt: null, editedBy: null, number: n },
});
const ctx: ViewCtx = { me: "u1", databaseId: "db1", timeZone: "Asia/Kolkata", weekStart: "monday", now: new Date("2026-12-15T06:00:00Z") };
const cfg = (w: object = {}) => resolveWorkload({ workload: { unit: "day", weeks: 2, capacity: {}, ...w } }, props);

test("workload spec reads leniently and validates", () => {
  const s = readViewSpec({ type: "workload", workload: { personPropId: "who", unit: "fortnight", weeks: 99, capacity: { u1: 6 } } }, props);
  assert.equal(s.type, "workload");
  assert.deepEqual(s.workload, { personPropId: "who", unit: "day", weeks: 2, capacity: { u1: 6 } });
  assert.equal(validateViewSpec({ ...defaultSpec("workload"), workload: { unit: "week", weeks: 4, capacity: {} } }, props).workload?.unit, "week");
  // Defaults: first person, first date, status as "open", stale ids ignored.
  const w = resolveWorkload({ workload: { personPropId: "gone", unit: "day", weeks: 2, capacity: {} } }, props);
  assert.equal(w.person?.id, "who");
  assert.equal(w.date?.id, "due");
  assert.equal(w.open?.id, "st");
  assert.equal(w.effort, undefined);
});

test("buckets per day, skips done rows, counts unassigned without flagging", () => {
  const rows = [
    row({ who: ["u1"], due: "2026-12-15", st: "todo" }),
    row({ who: ["u1", "u2"], due: "2026-12-15", st: "doing" }),
    row({ who: ["u1"], due: "2026-12-15", st: "done" }),
    row({ due: "2026-12-16" }),
    row({ who: ["u3"], due: "2027-03-01" }), // outside the window: u3 still gets a lane
  ];
  const cols = workloadColumns("2026-12-15", "day", 2);
  assert.equal(cols.length, 14);
  const lanes = bucketWorkload(rows, cfg(), cols);
  const by = Object.fromEntries(lanes.map((l) => [l.key, l]));
  assert.equal(by.u1.cells["2026-12-15"].load, 2);
  assert.equal(by.u2.cells["2026-12-15"].load, 1);
  assert.equal(by[""].cells["2026-12-16"].load, 1);
  assert.equal(by.u3.total, 0);
});

test("buckets per week from Monday in Asia/Kolkata", () => {
  const cols = workloadColumns("2026-12-17", "week", 2); // a Thursday
  assert.deepEqual(cols.map((c) => [c.start, c.end]), [["2026-12-14", "2026-12-20"], ["2026-12-21", "2026-12-27"]]);
  // 19:00 UTC on Sunday 20 Dec is 00:30 on Monday 21 Dec in Kolkata: next week, not this one.
  const rows = [row({ who: ["u1"] }, "2026-12-20T19:00:00Z"), row({ who: ["u1"] }, "2026-12-20T18:00:00Z"), row({ who: ["u1"], due: "2026-12-14" })];
  const lanes = bucketWorkload(rows, cfg({ datePropId: "made", unit: "week" }), cols, "Asia/Kolkata");
  assert.equal(lanes[0].cells["2026-12-14"].load, 2); // 23:30 Sunday + the 14th's row (created 14th)
  assert.equal(lanes[0].cells["2026-12-21"].load, 1);
});

test("a range counts on each day it spans and spreads its effort", () => {
  const rows = [row({ who: ["u1"], due: { start: "2026-12-14", end: "2026-12-17" }, hrs: 8 })];
  const cols = workloadColumns("2026-12-15", "day", 1); // the 14th is before the window
  const [l] = bucketWorkload(rows, cfg({ effortPropId: "hrs" }), cols);
  assert.deepEqual(["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((d) => l.cells[d].load), [2, 2, 2, 0]);
  assert.equal(l.cells["2026-12-15"].rows.length, 1);
  const [c] = bucketWorkload(rows, cfg(), cols);
  assert.deepEqual(["2026-12-15", "2026-12-16", "2026-12-17"].map((d) => c.cells[d].load), [1, 1, 1]);
  // Per week: one row, its shares summed.
  const [w] = bucketWorkload(rows, cfg({ effortPropId: "hrs", unit: "week" }), workloadColumns("2026-12-14", "week", 1));
  assert.equal(w.cells["2026-12-14"].load, 8);
  assert.equal(w.cells["2026-12-14"].rows.length, 1);
});

test("effort sums numbers as hours and durations as minutes", () => {
  const rows = [row({ who: ["u1"], due: "2026-12-15", hrs: 2.5, est: 90 }), row({ who: ["u1"], due: "2026-12-15", hrs: 3, est: 45 }), row({ who: ["u1"], due: "2026-12-15" })];
  const cols = workloadColumns("2026-12-15", "day", 1);
  assert.equal(bucketWorkload(rows, cfg({ effortPropId: "hrs" }), cols)[0].cells["2026-12-15"].load, 5.5);
  assert.equal(bucketWorkload(rows, cfg({ effortPropId: "est" }), cols)[0].cells["2026-12-15"].load, 2.25);
  assert.equal(bucketWorkload(rows, cfg({ effortPropId: "est" }), cols)[0].cells["2026-12-15"].rows.length, 3);
});

test("capacity flags: 8 h or 5 items a day, 5 working days a week, per-person override", () => {
  const day = "2026-12-15";
  const cols = workloadColumns(day, "day", 1);
  const items = Array.from({ length: 6 }, () => row({ who: ["u1", "u2"], due: day, hrs: 1.5 }));
  const lanes = bucketWorkload(items, cfg({ capacity: { u2: 6 } }), cols);
  const cell = (k: string) => lanes.find((l) => l.key === k)!.cells[day];
  assert.deepEqual([cell("u1").load, cell("u1").capacity, cell("u1").over], [6, 5, true]);
  assert.deepEqual([cell("u2").capacity, cell("u2").over], [6, false]);
  const hrs = bucketWorkload(items, cfg({ effortPropId: "hrs" }), cols)[0].cells[day];
  assert.deepEqual([hrs.load, hrs.capacity, hrs.over], [9, 8, true]);
  const week = bucketWorkload(items, cfg({ effortPropId: "hrs", unit: "week" }), workloadColumns(day, "week", 1))[0].cells["2026-12-14"];
  assert.deepEqual([week.capacity, week.over], [40, false]);
  // Done status off: "open" null counts every row.
  const all = bucketWorkload([row({ who: ["u1"], due: day, st: "done" })], cfg({ openPropId: null }), cols)[0].cells[day];
  assert.equal(all.load, 1);
});

test("the view's filters apply through applyView before bucketing", () => {
  const rows = [row({ who: ["u1"], due: "2026-12-15", hrs: 4 }), row({ who: ["u2"], due: "2026-12-15", hrs: 4 }), row({ who: ["u1"], due: "2026-12-15", hrs: 1 })];
  const spec = validateViewSpec(
    { ...defaultSpec("workload"), filter: { op: "and", children: [{ propId: "who", op: "contains", value: { token: "me" } }, { propId: "hrs", op: "gte", value: 2 }] } },
    props,
  );
  const filtered = applyView(rows, props, spec, ctx).groups.flatMap((g) => g.rows);
  const lanes = bucketWorkload(filtered, cfg({ effortPropId: "hrs" }), workloadColumns("2026-12-15", "day", 1));
  assert.deepEqual(lanes.map((l) => [l.key, l.cells["2026-12-15"].load]), [["u1", 4]]);
});

test("workload without weekends: weekday columns only, range effort on working days, weekly capacity override", () => {
  assert.deepEqual(
    workloadColumns("2026-12-14", "day", 1, false).map((c) => c.key),
    ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"],
  );
  const fri2mon = row({ who: "u1", due: { start: "2026-12-18", end: "2026-12-21" }, hrs: 8 });
  const satOnly = row({ who: "u1", due: "2026-12-19", hrs: 3 });
  const week = (w: object) => bucketWorkload([fri2mon, satOnly], cfg({ unit: "week", effortPropId: "hrs", ...w }), workloadColumns("2026-12-14", "week", 2))[0].cells;
  // With weekends: 2 h on each of Fri, Sat, Sun (week 1) and Mon (week 2), plus the Saturday task's 3 h.
  const on = week({});
  assert.deepEqual([on["2026-12-14"].load, on["2026-12-21"].load], [9, 2]);
  // Without: 4 h on Fri and 4 h on Mon; a Saturday-only task keeps its Saturday.
  const off = week({ weekends: false });
  assert.deepEqual([off["2026-12-14"].load, off["2026-12-21"].load], [7, 4]);
  // Default week capacity is 5 × 8 h; an override replaces it and drives the overload flag.
  assert.equal(off["2026-12-14"].capacity, 40);
  const tight = week({ weekends: false, weekCapacity: { u1: 6 } });
  assert.deepEqual([tight["2026-12-14"].capacity, tight["2026-12-14"].over, tight["2026-12-21"].over], [6, true, false]);
  // Day columns without weekends: no Saturday cell, Fri and Mon get half each.
  const days = bucketWorkload([fri2mon], cfg({ effortPropId: "hrs", weekends: false }), workloadColumns("2026-12-14", "day", 2, false))[0].cells;
  assert.equal(days["2026-12-19"], undefined);
  assert.deepEqual([days["2026-12-18"].load, days["2026-12-21"].load], [4, 4]);
});

test("PBS-7.2.16 pinViewDates: a date column added later doesn't move a calendar, timeline or workload view", () => {
  // The new columns' names would win the defaults (/start/ for a timeline, /due/ for workload); first-date for a calendar.
  const before = [p({ id: "title", name: "Task", type: "title" }), p({ id: "when", name: "When", type: "date" }), p({ id: "made", name: "Created", type: "created_time" })];
  const after = [...before, p({ id: "start", name: "Start date", type: "date" }), p({ id: "deadline", name: "Due", type: "date" })];
  for (const type of ["calendar", "timeline", "workload"] as const) {
    const pinned = pinViewDates(defaultSpec(type), before);
    const shown = type === "calendar" ? pinned.calendar?.datePropId : type === "timeline" ? timelineProps(pinned.timeline, after).start?.id : resolveWorkload(pinned, after).date?.id;
    assert.equal(shown, "when", type);
    assert.deepEqual(validateViewSpec(pinned, after), pinned, `${type} spec stays valid`);
  }
  // A saved choice and other view types come back as they were.
  const chosen = { ...defaultSpec("calendar"), calendar: { datePropId: "made", weekends: false, start: "sunday" as const } };
  assert.equal(pinViewDates(chosen, before), chosen);
  const table = defaultSpec("table");
  assert.equal(pinViewDates(table, before), table);
});
