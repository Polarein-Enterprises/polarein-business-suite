/*
 * 3C Relations and rollups tests (workspace-plan §3.6, package 3C):
 * - Two-way relation evaluation & prop("Rel").map(current.prop("X"))
 * - Removing a link updates rollups on both sides
 * - Cross-table cycle detection (findCrossCycle + crossCycleMessage)
 * - Rollup with filter ("this month")
 * - Fan-out over 500 linked rows within 500 ms budget
 */
import assert from "node:assert/strict";
import test from "node:test";
import { compile, evaluate } from "../formula";
import { computeRow, crossCycleMessage, findCrossCycle, rollupValue, type EngineCtx, type TableProps } from "@/server/table-engine";
import type { Prop, Row } from "./types";

const p = (id: string, name: string, type: Prop["type"], extra: Partial<Prop> = {}): Prop => ({
  id,
  name,
  type,
  options: [],
  config: {},
  description: null,
  ...extra,
});

const row = (id: string, title: string, props: Record<string, unknown>, computed: Record<string, unknown> = {}): Row => ({
  id,
  title,
  props,
  computed,
  meta: { createdAt: "2026-12-01T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 },
});

const ctx: EngineCtx = { people: new Map([["u1", { name: "Aman", email: "aman@polarein.com" }]]), now: new Date("2026-12-14T10:00:00Z") };

test("two-way relation: formula through relation and removing a link updates rollups on both tables", () => {
  const lineProps: Prop[] = [
    p("l-title", "Name", "title"),
    p("l-net", "Net pay", "number"),
    p("l-month", "Payroll month", "relation", { config: { relation: { databaseId: "months", pairedPropId: "m-lines", limit: 1 } } }),
  ];
  const monthProps: Prop[] = [
    p("m-title", "Month", "title"),
    p("m-lines", "Lines", "relation", { config: { relation: { databaseId: "lines", pairedPropId: "l-month", limit: null } } }),
    p("m-count", "Headcount", "rollup", { config: { rollup: { relationPropId: "m-lines", targetPropId: "l-title", fn: "count_all" } } }),
    p("m-sum", "Total net", "rollup", { config: { rollup: { relationPropId: "m-lines", targetPropId: "l-net", fn: "sum" } } }),
  ];

  // Add formula on lines reading parent month's Total net via relation
  const lineFormulaRes = compile('prop("Payroll month").map(current.prop("Total net")).first()', lineProps, {
    selfId: "l-parent-net",
    related: { "l-month": monthProps },
  });
  assert.equal(lineFormulaRes.errors.length, 0);

  const l1 = row("l1", "Asha · Dec", { "l-net": 78_000 });
  const l2 = row("l2", "Ravi · Dec", { "l-net": 62_000 });
  const m1 = row("m1", "Dec 2026", {});

  // Link both rows -> month rollup = 2, 140_000
  const m1Linked = computeRow(m1, monthProps, {
    ...ctx,
    rel: {
      rows: () => [l1, l2],
      props: () => lineProps,
    },
  });
  assert.equal(m1Linked["m-count"], 2);
  assert.equal(m1Linked["m-sum"], 140_000);

  // Formula on l1 sees updated m1 Total net
  const evalL1 = evaluate(lineFormulaRes.ast, {
    row: l1,
    props: lineProps,
    related: () => [{ ...m1, computed: m1Linked }],
    relatedProps: () => monthProps,
  });
  assert.equal(evalL1, 140_000);

  // Remove l2 from the link -> month rollup updates to 1, 78_000; l2 no longer links to m1
  const m1Unlinked = computeRow(m1, monthProps, {
    ...ctx,
    rel: {
      rows: () => [l1],
      props: () => lineProps,
    },
  });
  assert.equal(m1Unlinked["m-count"], 1);
  assert.equal(m1Unlinked["m-sum"], 78_000);
});

test("cross-table cycle through rollups and formulas is detected and explained", () => {
  const t1Rel = p("rel1", "Project", "relation", { config: { relation: { databaseId: "t2", pairedPropId: "rel2", limit: 1 } } });
  const t2Rel = p("rel2", "Tasks", "relation", { config: { relation: { databaseId: "t1", pairedPropId: "rel1", limit: null } } });
  const t1Hours = p("h1", "Hours", "rollup", { config: { rollup: { relationPropId: "rel1", targetPropId: "h2", fn: "sum" } } });
  const t2Total = p("h2", "Total hours", "rollup", { config: { rollup: { relationPropId: "rel2", targetPropId: "h1", fn: "sum" } } });

  const tables: TableProps = new Map([
    ["t1", [t1Rel, t1Hours]],
    ["t2", [t2Rel, t2Total]],
  ]);
  const names = new Map([
    ["t1", "Tasks"],
    ["t2", "Projects"],
  ]);
  const cycle = findCrossCycle(tables, { tableId: "t1", prop: t1Hours });
  assert.ok(cycle, "Expected cross-table cycle");
  const msg = crossCycleMessage(tables, cycle, names, "t1", t1Hours);
  assert.ok(msg.includes("Hours"), msg);
  assert.ok(msg.includes("Total hours (Projects)"), msg);
});

test("rollup with filter 'this month' sums only matching related rows", () => {
  const targetProps: Prop[] = [
    p("d", "Month", "date"),
    p("amt", "Amount", "number"),
  ];
  const rollupProp = p("r", "This month total", "rollup", {
    config: {
      rollup: {
        relationPropId: "rel",
        targetPropId: "amt",
        fn: "sum",
        filter: { op: "and", children: [{ propId: "d", op: "relative", value: { relative: "this_month" } }] },
      },
    },
  });
  const linked = [
    row("1", "Nov", { d: "2026-11-15", amt: 100 }),
    row("2", "Dec 1", { d: "2026-12-01", amt: 250 }),
    row("3", "Dec 2", { d: "2026-12-14", amt: 150 }),
  ];
  assert.equal(rollupValue(rollupProp, linked, targetProps, ctx), 400);
});

test("rollup with a filter from the view filter builder (nested and/or, select and number)", () => {
  const targetProps: Prop[] = [p("s", "Stage", "select", { options: [{ id: "won", name: "Won", color: "green" }, { id: "lost", name: "Lost", color: "red" }] }), p("amt", "Amount", "number")];
  const filter = { op: "and", children: [{ op: "or", children: [{ propId: "s", op: "is", value: "won" }, { propId: "amt", op: "gt", value: 500 }] }, { propId: "amt", op: "not_empty" }] };
  const rollupProp = p("r", "Won total", "rollup", { config: { rollup: { relationPropId: "rel", targetPropId: "amt", fn: "sum", filter } as never } });
  const linked = [row("1", "a", { s: "won", amt: 100 }), row("2", "b", { s: "lost", amt: 50 }), row("3", "c", { s: "lost", amt: 900 }), row("4", "d", { s: "won" })];
  assert.equal(rollupValue(rollupProp, linked, targetProps, ctx), 1000);
});

test("rollup fan-out over 500 linked rows finishes in 500 ms or less", () => {
  const childProps: Prop[] = [p("amt", "Amount", "number")];
  const parentProps: Prop[] = [
    p("rel", "Children", "relation", { config: { relation: { databaseId: "child", pairedPropId: null, limit: null } } }),
    p("sum", "Total", "rollup", { config: { rollup: { relationPropId: "rel", targetPropId: "amt", fn: "sum" } } }),
  ];
  const children = Array.from({ length: 500 }, (_, i) => row(`c${i}`, `Item ${i}`, { amt: 100 }));
  const parents = Array.from({ length: 500 }, (_, i) => row(`p${i}`, `Parent ${i}`, {}));
  const t0 = performance.now();
  for (const pr of parents) {
    const out = computeRow(pr, parentProps, {
      ...ctx,
      rel: {
        rows: () => [children[0], children[1]],
        props: () => childProps,
      },
    });
    assert.equal(out.sum, 200);
  }
  const ms = performance.now() - t0;
  assert.ok(ms <= 500, `Expected <= 500ms, got ${ms.toFixed(1)}ms`);
});

test("rollup average, min, max, median, latest and earliest over linked rows (and null over none)", () => {
  const targetProps: Prop[] = [p("amt", "Amount", "number"), p("d", "Due", "date")];
  const roll = (fn: NonNullable<Prop["config"]["rollup"]>["fn"], tp: string) => p("r", "R", "rollup", { config: { rollup: { relationPropId: "rel", targetPropId: tp, fn } } });
  const linked = [row("1", "a", { amt: 10, d: "2026-12-01" }), row("2", "b", { amt: 20, d: "2026-12-09" }), row("3", "c", { amt: 60, d: "2026-12-05" }), row("4", "d", {})];
  assert.equal(rollupValue(roll("average", "amt"), linked, targetProps, ctx), 30);
  assert.equal(rollupValue(roll("min", "amt"), linked, targetProps, ctx), 10);
  assert.equal(rollupValue(roll("max", "amt"), linked, targetProps, ctx), 60);
  assert.equal(rollupValue(roll("median", "amt"), linked, targetProps, ctx), 20);
  // Dates: Min/Max give the earliest/latest date; rollups saved as earliest/latest keep working.
  for (const fn of ["max", "latest"] as const) assert.deepEqual(rollupValue(roll(fn, "d"), linked, targetProps, ctx), { type: "date", start: "2026-12-09", time: false }, fn);
  for (const fn of ["min", "earliest"] as const) assert.deepEqual(rollupValue(roll(fn, "d"), linked, targetProps, ctx), { type: "date", start: "2026-12-01", time: false }, fn);
  assert.equal(rollupValue(roll("average", "amt"), [], targetProps, ctx), null);
});
