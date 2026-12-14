import assert from "node:assert/strict";
import test from "node:test";
import type { Prop, Row } from "@/lib/props/types";
import { applyView, type ViewCtx } from "./apply";
import { monthGrid, placeRowsOnDays, rescheduleDate, weekGrid, weekdayLabels } from "./calendar";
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
});
