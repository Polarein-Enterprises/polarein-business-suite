import assert from "node:assert/strict";
import test from "node:test";
import type { Prop, Row } from "@/lib/props/types";
import { applyView, type ViewCtx } from "./apply";
import { dropDate, monthGrid, placeRowsOnDays, rescheduleDate, timelineProps, timelineSpan, timelineWindow, weekGrid, weekdayLabels } from "./calendar";
import { chartApplySpec, extractChartGroups } from "./charts";
import { defaultSpec } from "./spec";

const p = (id: string, name: string, type: Prop["type"], extra: Partial<Prop> = {}): Prop => ({
  id,
  name,
  type,
  options: [],
  config: {},
  description: null,
  ...extra,
});

const r = (id: string, title: string, props: Record<string, unknown>, computed: Record<string, unknown> = {}): Row => ({
  id,
  title,
  props,
  computed,
  meta: { createdAt: "2026-12-01T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 },
});

const ctx: ViewCtx = { me: "u1", timeZone: "Asia/Kolkata", weekStart: "monday", now: new Date("2026-12-14T12:00:00Z") };

test("calendar: Monday week start grids December 2026 and preserves Sunday start option", () => {
  // Dec 1, 2026 is a Tuesday. Monday start grid begins on Monday Nov 30, 2026.
  const mon = monthGrid("2026-12", "monday");
  assert.equal(mon.weeks[0][0], "2026-11-30");
  assert.equal(mon.weeks[0][6], "2026-12-06");
  assert.equal(mon.days.at(-1), "2027-01-03");
  assert.equal(weekdayLabels("monday", true)[0], "Mon");
  assert.equal(weekdayLabels("monday", false).length, 5);

  const sun = monthGrid("2026-12", "sunday");
  assert.equal(sun.weeks[0][0], "2026-11-29");
  assert.deepEqual(weekGrid("2026-12-16", "monday"), [
    "2026-12-14",
    "2026-12-15",
    "2026-12-16",
    "2026-12-17",
    "2026-12-18",
    "2026-12-19",
    "2026-12-20",
  ]);
});

test("calendar: places date ranges across days and reschedules keeping time and span", () => {
  const dateProp = p("d", "Due", "date");
  const rows = [r("1", "Trip", { d: "2026-12-10/2026-12-12" }), r("2", "Call", { d: "2026-12-14T09:30" })];
  const grid = placeRowsOnDays(rows, dateProp, weekGrid("2026-12-10", "monday"));
  assert.equal(grid.get("2026-12-10")?.[0].isStart, true);
  assert.equal(grid.get("2026-12-11")?.[0].isStart, false);
  assert.equal(grid.get("2026-12-12")?.[0].isEnd, true);

  assert.equal(rescheduleDate("2026-12-10/2026-12-12", "2026-12-15"), "2026-12-15/2026-12-17");
  assert.equal(rescheduleDate("2026-12-14T09:30", "2026-12-20"), "2026-12-20T09:30");
});

test("calendar: a range grabbed on its third day moves by drop minus grabbed, not to the drop day (M2)", () => {
  // 10–12 Dec, grabbed on the 12th, dropped on the 15th: moves 3 days to 13–15 Dec.
  assert.equal(dropDate("2026-12-10/2026-12-12", "2026-12-15", "2026-12-12"), "2026-12-13/2026-12-15");
  // Grabbed on its first day, it behaves like before.
  assert.equal(dropDate("2026-12-10/2026-12-12", "2026-12-15", "2026-12-10"), "2026-12-15/2026-12-17");
  // Across a month end, keeping the time.
  assert.equal(dropDate("2026-12-30T09:30/2027-01-02T10:00", "2027-01-05", "2027-01-01"), "2027-01-03T09:30/2027-01-06T10:00");
  // Empty cell: the drop day.
  assert.equal(dropDate(null, "2026-12-15", "2026-12-12"), "2026-12-15");
});

test("chart aggregation reuses applyView group calculations, omitZero and cumulative", () => {
  const props: Prop[] = [
    p("t", "Name", "title"),
    p("m", "Month", "date"),
    p("net", "Net pay", "number"),
  ];
  const rows: Row[] = [
    r("1", "A · Nov", { m: "2026-11-01", net: 50_000 }),
    r("2", "B · Nov", { m: "2026-11-01", net: 60_000 }),
    r("3", "A · Dec", { m: "2026-12-01", net: 55_000 }),
    r("4", "Zero · Jan", { m: "2027-01-01", net: 0 }),
  ];

  const byMonthSpec = {
    ...defaultSpec("table"),
    group: { propId: "m", bucket: "month" as const, hideEmpty: true, order: "asc" as const, collapsed: [] },
    calcs: { net: "sum" as const },
  };
  const tableRes = applyView(rows, props, byMonthSpec, ctx);

  const chartSpec = {
    ...defaultSpec("chart"),
    chart: { kind: "bar" as const, x: { propId: "m", bucket: "month" as const }, y: { fn: "sum" as const, propId: "net" }, cumulative: false, omitZero: false, height: "m" as const, labels: true, grid: true },
  };
  const chartRes = applyView(rows, props, chartApplySpec(chartSpec, props), ctx);
  const { groups, total } = extractChartGroups(chartRes, chartSpec, props);

  assert.equal(groups.length, 3);
  assert.equal(groups[0].value, tableRes.groups[0].calcs.net);
  assert.equal(groups[1].value, tableRes.groups[1].calcs.net);
  assert.equal(total, 165_000);

  const cumSpec = { ...chartSpec, chart: { ...chartSpec.chart, cumulative: true, omitZero: true } };
  const cum = extractChartGroups(applyView(rows, props, chartApplySpec(cumSpec, props), ctx), cumSpec, props);
  assert.deepEqual(
    cum.groups.map((g) => g.value),
    [110_000, 165_000],
  );

  // L4: an average's total is the rows' average (41,250), not the sum of the month averages; shares use the sum.
  const avgSpec = { ...chartSpec, chart: { ...chartSpec.chart, kind: "donut" as const, y: { fn: "average" as const, propId: "net" } } };
  const avg = extractChartGroups(applyView(rows, props, chartApplySpec(avgSpec, props), ctx), avgSpec, props);
  assert.deepEqual(avg.groups.map((g) => g.value), [55_000, 55_000, 0]);
  assert.equal(avg.total, 41_250);
  assert.equal(avg.sum, 110_000);
  // Omit zero values drops the zero bar only; it doesn't hide groups.
  assert.equal(chartApplySpec({ ...chartSpec, chart: { ...chartSpec.chart, omitZero: true } }, props).group?.hideEmpty, false);
});

test("timeline (M4): window per zoom around an anchor, column pick, bar span from start to end column", () => {
  assert.deepEqual(timelineWindow("day", "2026-12-15"), { start: "2026-11-22", end: "2027-02-21" });
  assert.deepEqual(timelineWindow("month", "2026-12-15"), { start: "2026-09-14", end: "2027-09-14" });
  const tp = [p("s", "Start", "date"), p("d", "Due", "date"), p("c", "Created", "created_time")];
  // Defaults: a "start" column, then an end/due one; a saved start keeps the saved end (none = same as start).
  assert.deepEqual(Object.values(timelineProps(undefined, tp)).map((x) => x?.id), ["s", "d"]);
  assert.deepEqual(Object.values(timelineProps({ startPropId: "d" }, tp)).map((x) => x?.id), ["d", undefined]);
  assert.deepEqual(Object.values(timelineProps({ startPropId: "gone" }, tp)).map((x) => x?.id), ["s", "d"]);
  const r = (props: Row["props"]): Row => ({ id: "r", title: "", props, computed: {}, meta: { createdAt: "2026-12-01T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 } });
  assert.deepEqual(timelineSpan(r({ s: "2026-12-01", d: "2026-12-20" }), tp[0], tp[1]), { start: "2026-12-01", end: "2026-12-20" });
  // An end before the start is ignored; no start means no bar.
  assert.deepEqual(timelineSpan(r({ s: "2026-12-10", d: "2026-12-01" }), tp[0], tp[1]), { start: "2026-12-10", end: "2026-12-10" });
  assert.equal(timelineSpan(r({ d: "2026-12-01" }), tp[0], tp[1]), null);
});
