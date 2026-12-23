import assert from "node:assert/strict";
import test from "node:test";
import type { Prop, Row } from "@/lib/props/types";
import { applyView, type ViewCtx } from "./apply";
import { chartApplySpec, comparisonOf, extractChartGroups } from "./charts";
import { defaultSpec, propIdsOf, readViewSpec, type ViewSpec } from "./spec";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const p = (i: number, name: string, type: Prop["type"], options: Prop["options"] = []): Prop => ({ id: id(i), name, type, options, config: {}, description: null });
const [name, stage, team, when, amount] = [p(1, "Name", "title"), p(2, "Stage", "select", [{ id: "a", name: "A", color: "blue" }, { id: "b", name: "B", color: "red" }]), p(3, "Team", "select", [{ id: "x", name: "X", color: "green" }, { id: "y", name: "Y", color: "gray" }]), p(4, "When", "date"), p(5, "Amount", "number")];
const props = [name, stage, team, when, amount];
const row = (n: number, s: string, t: string, date: string, v: number): Row => ({ id: `r${n}`, title: `r${n}`, props: { [stage.id]: s, [team.id]: t, [when.id]: date, [amount.id]: v }, computed: {}, meta: { createdAt: "2026-12-01T00:00:00Z", createdBy: "u", editedAt: null, editedBy: null, number: n } });
const rows = [row(1, "a", "x", "2026-12-02", 10), row(2, "a", "y", "2026-12-20", 5), row(3, "b", "x", "2026-11-05", 4), row(4, "a", "x", "2026-11-09", 6)];
const ctx: ViewCtx = { me: "u", timeZone: "Asia/Kolkata", weekStart: "monday", now: new Date("2026-12-14T12:00:00Z") };
const spec = (chart: Partial<NonNullable<ViewSpec["chart"]>>, type: ViewSpec["type"] = "chart"): ViewSpec => ({ ...defaultSpec(), type, chart: { kind: "bar", x: { propId: stage.id }, y: { fn: "sum", propId: amount.id }, cumulative: false, omitZero: false, height: "m", labels: true, grid: true, ...chart } });
const run = (s: ViewSpec) => extractChartGroups(applyView(rows, props, chartApplySpec(s, props), ctx), s, props);

test("TB-3: a chart is split by a second column, one value per series", () => {
  const r = run(spec({ split: team.id }));
  assert.deepEqual(r.series.map((s) => [s.key, s.color]), [["x", "green"], ["y", "gray"]]);
  assert.deepEqual(r.groups.map((g) => [g.key, g.parts, g.value]), [["a", [16, 5], 21], ["b", [4, 0], 4]]);
});

test("split: running totals are kept per series; no split, the x column itself and a pie are not split", () => {
  assert.deepEqual(run(spec({ split: team.id, cumulative: true })).groups.map((g) => g.parts), [[16, 5], [20, 5]]);
  for (const s of [spec({}), spec({ split: stage.id }), spec({ split: team.id, kind: "donut" })]) {
    const r = run(s);
    assert.deepEqual(r.series, []);
    assert.equal(r.groups[0].parts, undefined);
  }
});

test("TB-3: a number is compared with the previous period", () => {
  const month = spec({ kind: "number", x: undefined, compare: { propId: when.id, period: "month" } }, "number");
  const data = applyView(rows, props, chartApplySpec(month, props), ctx);
  assert.deepEqual(comparisonOf(data, month, props, ctx.now, ctx.timeZone), { current: 15, previous: 10 });
  const count = spec({ kind: "number", x: undefined, y: { fn: "count_all" }, compare: { propId: when.id, period: "day" } }, "number");
  assert.deepEqual(comparisonOf(applyView(rows, props, chartApplySpec(count, props), ctx), count, props, ctx.now, ctx.timeZone), { current: 0, previous: 0 });
  const avg = spec({ kind: "number", x: undefined, y: { fn: "average", propId: amount.id }, compare: { propId: when.id, period: "year" } }, "number");
  assert.deepEqual(comparisonOf(applyView(rows, props, chartApplySpec(avg, props), ctx), avg, props, ctx.now, ctx.timeZone), { current: 6.25, previous: null });
  assert.equal(comparisonOf(data, spec({ kind: "number" }, "number"), props, ctx.now, ctx.timeZone), null);
  // Until the server's answer for the new setting arrives the rows are still grouped some other way: no figures, not "0 and 0".
  assert.equal(comparisonOf(applyView(rows, props, chartApplySpec(spec({}), props), ctx), month, props, ctx.now, ctx.timeZone), null);
});

test("the comparison column is checked like any other and dropped alone when it is gone", () => {
  const s = spec({ kind: "number", compare: { propId: when.id, period: "week" } }, "number");
  assert.ok(propIdsOf(s).includes(when.id));
  const read = readViewSpec(s, props.filter((x) => x !== when));
  assert.equal(read.chart?.kind, "number");
  assert.equal(read.chart?.compare, undefined);
});
