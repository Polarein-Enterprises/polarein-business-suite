import assert from "node:assert/strict";
import { test } from "node:test";
import type { CalcFn, Prop, Row } from "@/lib/props/types";
import { applyView, calculate, compileFilter, relativeRange, sliceGroups, type ViewCtx } from "./apply";
import { CALCS, defaultSpec, OPS, readViewSpec, validateViewSpec, type Condition, type FilterGroup, type ViewSpec } from "./spec";

const prop = (id: string, type: Prop["type"], extra: Partial<Prop> = {}): Prop => ({ id, name: id, type, options: [], config: {}, description: null, ...extra });
const opts = [
  { id: "todo", name: "To do", color: "gray" as const, group: "todo" as const },
  { id: "doing", name: "Doing", color: "blue" as const, group: "in_progress" as const },
  { id: "done", name: "Done", color: "green" as const, group: "complete" as const },
];
const props: Prop[] = [
  prop("title", "title"),
  prop("s", "status", { options: opts }),
  prop("sel", "select", { options: opts }),
  prop("m", "multi_select", { options: opts }),
  prop("n", "number"),
  prop("d", "date"),
  prop("c", "checkbox"),
  prop("u", "url"),
  prop("p", "person"),
  prop("ct", "created_time"),
  prop("cb", "created_by"),
  prop("f", "formula", { config: { formula: { text: "", ast: null, deps: [], type: "number", volatile: false, error: null } } }),
];
const row = (id: string, title: string, p: Record<string, unknown>, extra: Partial<Row> = {}): Row => ({
  id,
  title,
  props: p,
  computed: {},
  meta: { createdAt: "2026-11-30T20:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: Number(id) },
  ...extra,
});
const rows: Row[] = [
  row("1", "Alpha task", { s: "todo", sel: "todo", m: ["todo", "doing"], n: 5, d: "2026-12-01", c: true, u: "https://a.com", p: ["u1"] }, { computed: { f: 10 } }),
  row("2", "Beta", { s: "doing", sel: "doing", m: ["done"], n: 15, d: "2026-11-30", p: ["u2"] }, { computed: { f: 30 }, meta: { createdAt: "2026-12-01T10:00:00Z", createdBy: "u2", editedAt: null, editedBy: null, number: 2 } }),
  row("3", "gamma", { s: "done", n: 10, d: "2027-01-15", c: true }),
  row("4", "", {}),
];
// 14 Dec 2026, 20:00 UTC = 15 Dec 01:30 in Kolkata (a Tuesday there).
const ctx: ViewCtx = { me: "u1", timeZone: "Asia/Kolkata", weekStart: "monday", now: new Date("2026-12-14T20:00:00Z"), people: new Map([["u1", "Asha"], ["u2", "Ravi"]]) };
const spec = (s: Partial<ViewSpec>): ViewSpec => ({ ...defaultSpec(), ...s });
const where = (...children: (Condition | FilterGroup)[]): FilterGroup => ({ op: "and", children });
const ids = (f: FilterGroup) => rows.filter(compileFilter(f, props, ctx)).map((r) => r.id);
const one = (propId: string, op: Condition["op"], value?: unknown) => ids(where({ propId, op, value }));

test("text operators (title, url)", () => {
  assert.deepEqual(one("title", "is", "beta"), ["2"]);
  assert.deepEqual(one("title", "is_not", "beta"), ["1", "3", "4"]);
  assert.deepEqual(one("title", "contains", "TA"), ["1", "2"]);
  assert.deepEqual(one("title", "not_contains", "ta"), ["3", "4"]);
  assert.deepEqual(one("title", "starts_with", "g"), ["3"]);
  assert.deepEqual(one("title", "ends_with", "task"), ["1"]);
  assert.deepEqual(one("title", "empty"), ["4"]);
  assert.deepEqual(one("u", "not_empty"), ["1"]);
  assert.deepEqual(one("title", "contains", ""), ["1", "2", "3", "4"], "no value yet: doesn't filter");
});

test("number operators, including a number formula", () => {
  assert.deepEqual(one("n", "eq", 10), ["3"]);
  assert.deepEqual(one("n", "neq", 10), ["1", "2", "4"]);
  assert.deepEqual(one("n", "gt", 5), ["2", "3"]);
  assert.deepEqual(one("n", "lt", 10), ["1"]);
  assert.deepEqual(one("n", "gte", 10), ["2", "3"]);
  assert.deepEqual(one("n", "lte", "10"), ["1", "3"]);
  assert.deepEqual(one("n", "empty"), ["4"]);
  assert.deepEqual(one("n", "not_empty"), ["1", "2", "3"]);
  assert.deepEqual(one("f", "gt", 20), ["2"]);
  assert.deepEqual(one("f", "empty"), ["3", "4"]);
});

test("select and status operators, status group", () => {
  assert.deepEqual(one("sel", "is", "doing"), ["2"]);
  assert.deepEqual(one("sel", "is_not", "doing"), ["1", "3", "4"]);
  assert.deepEqual(one("sel", "empty"), ["3", "4"]);
  assert.deepEqual(one("sel", "not_empty"), ["1", "2"]);
  assert.deepEqual(one("s", "group_is", "complete"), ["3"]);
  assert.deepEqual(one("s", "is", "todo"), ["1"]);
});

test("multi-select, person and created by operators, with me", () => {
  assert.deepEqual(one("m", "contains", "doing"), ["1"]);
  assert.deepEqual(one("m", "not_contains", "doing"), ["2", "3", "4"]);
  assert.deepEqual(one("m", "empty"), ["3", "4"]);
  assert.deepEqual(one("m", "not_empty"), ["1", "2"]);
  assert.deepEqual(one("p", "contains", { token: "me" }), ["1"]);
  assert.deepEqual(one("p", "not_contains", { token: "me" }), ["2", "3", "4"]);
  assert.deepEqual(one("cb", "contains", { token: "me" }), ["1", "3", "4"]);
});

test("date operators, created time in Kolkata", () => {
  assert.deepEqual(one("d", "is", "2026-12-01"), ["1"]);
  assert.deepEqual(one("d", "before", "2026-12-01"), ["2"]);
  assert.deepEqual(one("d", "after", "2026-12-01"), ["3"]);
  assert.deepEqual(one("d", "on_or_before", "2026-12-01"), ["1", "2"]);
  assert.deepEqual(one("d", "on_or_after", "2026-12-01"), ["1", "3"]);
  assert.deepEqual(one("d", "between", ["2026-11-01", "2026-12-31"]), ["1", "2"]);
  assert.deepEqual(one("d", "empty"), ["4"]);
  assert.deepEqual(one("d", "not_empty"), ["1", "2", "3"]);
  // 30 Nov 20:00 UTC is 1 Dec 01:30 in Kolkata
  assert.deepEqual(one("ct", "is", "2026-12-01"), ["1", "2", "3", "4"]);
});

test("relative dates in Asia/Kolkata across a month boundary", () => {
  assert.deepEqual(relativeRange("today", ctx), ["2026-12-15", "2026-12-15"]); // UTC is still the 14th
  assert.deepEqual(relativeRange("this_week", ctx), ["2026-12-14", "2026-12-20"]);
  assert.deepEqual(relativeRange("last_month", ctx), ["2026-11-01", "2026-11-30"]);
  assert.deepEqual(relativeRange("next_month", ctx), ["2027-01-01", "2027-01-31"]);
  const eom: ViewCtx = { ...ctx, now: new Date("2026-11-30T19:00:00Z") }; // 1 Dec 00:30 in Kolkata
  assert.deepEqual(relativeRange("this_month", eom), ["2026-12-01", "2026-12-31"]);
  assert.deepEqual(relativeRange("yesterday", eom), ["2026-11-30", "2026-11-30"]);
  assert.deepEqual(rows.filter(compileFilter(where({ propId: "d", op: "relative", value: { relative: "this_month" } }), props, eom)).map((r) => r.id), ["1"]);
  assert.deepEqual(rows.filter(compileFilter(where({ propId: "d", op: "is", value: { relative: "yesterday" } }), props, eom)).map((r) => r.id), ["2"]);
  assert.deepEqual(rows.filter(compileFilter(where({ propId: "d", op: "relative", value: { relative: "past_days", n: 2 } }), props, eom)).map((r) => r.id), ["1", "2"]);
  assert.deepEqual(relativeRange("this_week", { ...ctx, weekStart: "sunday" }), ["2026-12-13", "2026-12-19"]);
});

test("checkbox operators", () => {
  assert.deepEqual(one("c", "checked"), ["1", "3"]);
  assert.deepEqual(one("c", "unchecked"), ["2", "4"]);
});

test("every kind lists its operators", () => {
  assert.deepEqual(OPS.number, ["eq", "neq", "gt", "lt", "gte", "lte", "empty", "not_empty"]);
  assert.ok(OPS.status.includes("group_is") && !OPS.select.includes("group_is"));
});

test("nested and/or filters at depth 3", () => {
  // n > 5 AND (status is todo OR (checkbox checked AND title contains gam))
  const f: FilterGroup = where(
    { propId: "n", op: "gte", value: 5 },
    { op: "or", children: [{ propId: "s", op: "is", value: "todo" }, where({ propId: "c", op: "checked" }, { propId: "title", op: "contains", value: "gam" })] },
  );
  assert.deepEqual(ids(f), ["1", "3"]);
  assert.deepEqual(ids({ op: "or", children: [] }), ["1", "2", "3", "4"]);
  assert.deepEqual(ids(where({ propId: "gone", op: "is", value: "x" })), ["1", "2", "3", "4"], "deleted property: ignored");
  assert.doesNotThrow(() => validateViewSpec(spec({ filter: f }), props));
});

test("validation: depth 4, 51 conditions and unknown ids are refused", () => {
  const deep = where(where(where(where({ propId: "n", op: "empty" }))));
  assert.throws(() => validateViewSpec(spec({ filter: deep }), props), /at most 3 levels/);
  const many = where(...Array.from({ length: 51 }, () => ({ propId: "n", op: "empty" as const })));
  assert.throws(() => validateViewSpec(spec({ filter: many }), props), /50/);
  const spread = where(...Array.from({ length: 26 }, () => where({ propId: "n", op: "empty" }, { propId: "n", op: "empty" })));
  assert.throws(() => validateViewSpec(spec({ filter: spread }), props), /50/);
  assert.throws(() => validateViewSpec(spec({ sorts: [{ propId: "nope", dir: "asc" }] }), props), /no longer exists/);
  assert.throws(() => validateViewSpec({ ...spec({}), loadLimit: 7 }, props));
});

test("lenient read drops unknown ids and keeps the other fields", () => {
  const stored = {
    ...spec({ loadLimit: 10, frozen: 1, rowHeight: "compact" }),
    sorts: [{ propId: "nope", dir: "asc" }, { propId: "n", dir: "desc" }],
    group: { propId: "nope", hideEmpty: false, order: "asc", collapsed: [] },
    calcs: { n: "sum", nope: "sum" },
    filter: where({ propId: "nope", op: "is", value: 1 }, { propId: "n", op: "gt", value: 1 }),
    props: [{ id: "n", visible: false }, { id: "nope", visible: true }],
    lines: "zigzag",
  };
  const s = readViewSpec(stored, props);
  assert.equal(s.loadLimit, 10);
  assert.equal(s.frozen, 1);
  assert.equal(s.rowHeight, "compact");
  assert.equal(s.lines, "grid", "bad field falls back to default");
  assert.deepEqual(s.sorts, [{ propId: "n", dir: "desc" }]);
  assert.equal(s.group, null);
  assert.deepEqual(s.calcs, { n: "sum" });
  assert.deepEqual(s.filter, where({ propId: "n", op: "gt", value: 1 }));
  assert.deepEqual(s.props[0], { id: "n", visible: false });
  assert.equal(s.props.length, props.length, "new columns appended");
  assert.deepEqual(readViewSpec(null, props).sorts, []);
});

test("multiple sorts with empties last", () => {
  const r = applyView(rows, props, spec({ sorts: [{ propId: "c", dir: "desc" }, { propId: "n", dir: "desc" }] }), ctx);
  assert.deepEqual(r.groups[0].rows.map((x) => x.id), ["3", "1", "2", "4"]);
  const s = applyView(rows, props, spec({ sorts: [{ propId: "d", dir: "desc" }] }), ctx);
  assert.deepEqual(s.groups[0].rows.map((x) => x.id), ["3", "1", "2", "4"]);
  const t = applyView(rows, props, spec({ sorts: [{ propId: "title", dir: "asc" }] }), ctx);
  assert.deepEqual(t.groups[0].rows.map((x) => x.id), ["1", "2", "3", "4"]);
});

test("search matches titles and option and person names", () => {
  assert.deepEqual(applyView(rows, props, spec({}), ctx, "ravi").groups[0].rows.map((r) => r.id), ["2"]);
  assert.deepEqual(applyView(rows, props, spec({}), ctx, "done").groups[0].rows.map((r) => r.id), ["2", "3"]);
});

test("group by month bucket, with sub-groups and calculations", () => {
  const r = applyView(
    rows,
    props,
    spec({ group: { propId: "d", bucket: "month", hideEmpty: false, order: "asc", collapsed: [] }, subGroup: { propId: "c", hideEmpty: true, order: "asc", collapsed: [] }, calcs: { n: "sum" } }),
    ctx,
  );
  assert.deepEqual(r.groups.map((g) => [g.key, g.label, g.count, g.calcs.n]), [
    ["2026-11", "Nov 2026", 1, 15],
    ["2026-12", "Dec 2026", 1, 5],
    ["2027-01", "Jan 2027", 1, 10],
    ["", "No d", 1, 0],
  ]);
  assert.deepEqual(r.groups[1].sub!.map((g) => [g.label, g.count]), [["Checked", 1]]);
  assert.equal(r.total, 4);
  assert.equal(r.calcs.n, 30);
});

test("group by status shows every option, hide empty, desc and manual order; multi-select repeats rows", () => {
  const g = (x: Partial<ViewSpec["group"] & object>) => applyView(rows, props, spec({ group: { propId: "sel", hideEmpty: false, order: "asc", collapsed: [], ...x } }), ctx).groups.map((y) => `${y.label}:${y.count}`);
  assert.deepEqual(g({}), ["To do:1", "Doing:1", "Done:0", "No sel:2"]);
  assert.deepEqual(g({ hideEmpty: true }), ["To do:1", "Doing:1", "No sel:2"]);
  assert.deepEqual(g({ order: "desc" }), ["Done:0", "Doing:1", "To do:1", "No sel:2"]);
  assert.deepEqual(g({ order: "manual", manual: ["doing", "done"] }), ["Doing:1", "Done:0", "To do:1", "No sel:2"]);
  const m = applyView(rows, props, spec({ group: { propId: "m", hideEmpty: true, order: "asc", collapsed: [] } }), ctx);
  assert.deepEqual(m.groups.map((y) => `${y.label}:${y.count}`), ["To do:1", "Doing:1", "Done:1", "No m:2"]);
  const p = applyView(rows, props, spec({ group: { propId: "p", hideEmpty: true, order: "asc", collapsed: [] } }), ctx);
  assert.deepEqual(p.groups.map((y) => y.label), ["Asha", "Ravi", "No p"]);
  const n = applyView(rows, props, spec({ group: { propId: "n", bucket: { size: 10 }, hideEmpty: true, order: "asc", collapsed: [] } }), ctx);
  assert.deepEqual(n.groups.map((y) => `${y.label}:${y.count}`), ["0 to 10:1", "10 to 20:2", "No n:1"]);
  const rel = applyView(rows, props, spec({ group: { propId: "d", bucket: "relative", hideEmpty: true, order: "asc", collapsed: [] } }), ctx);
  assert.deepEqual(rel.groups.map((y) => `${y.label}:${y.count}`), ["Last 30 days:2", "Jan 2027:1", "No d:1"]);
});

test("every calculation function", () => {
  const p = (id: string) => props.find((x) => x.id === id)!;
  const c = (fn: CalcFn, id: string) => calculate(fn, rows, p(id), ctx);
  assert.equal(c("count_all", "n"), 4);
  assert.equal(c("count_values", "n"), 3);
  assert.equal(c("count_values", "m"), 3);
  assert.equal(c("count_unique", "m"), 3);
  assert.equal(c("count_unique", "sel"), 2);
  assert.equal(c("count_empty", "n"), 1);
  assert.equal(c("count_not_empty", "n"), 3);
  assert.equal(c("percent_empty", "n"), 25);
  assert.equal(c("percent_not_empty", "n"), 75);
  assert.equal(c("sum", "n"), 30);
  assert.equal(c("average", "n"), 10);
  assert.equal(c("median", "n"), 10);
  assert.equal(calculate("median", rows.slice(0, 2), p("n"), ctx), 10);
  assert.equal(c("min", "n"), 5);
  assert.equal(c("max", "n"), 15);
  assert.equal(c("range", "n"), 10);
  assert.equal(c("earliest", "d"), "2026-11-30");
  assert.equal(c("latest", "d"), "2027-01-15");
  assert.equal(c("date_range", "d"), 46);
  assert.equal(c("checked", "c"), 2);
  assert.equal(c("unchecked", "c"), 2);
  assert.equal(c("percent_checked", "c"), 50);
  assert.equal(c("percent_unchecked", "c"), 50);
  assert.equal(c("sum", "f"), 40);
  assert.equal(c("show_original", "n"), null);
  assert.equal(calculate("average", [], p("n"), ctx), null);
  assert.equal(calculate("sum", [], p("n"), ctx), 0);
  assert.ok(CALCS.number.includes("median") && CALCS.date.includes("date_range"));
});

test("sliceGroups keeps counts and cuts rows; collapsed groups send none", () => {
  const s = spec({ loadLimit: 10, group: { propId: "sel", hideEmpty: false, order: "asc", collapsed: ["todo"] } });
  const many = Array.from({ length: 30 }, (_, i) => row(String(i + 10), `r${i}`, { sel: i % 2 ? "doing" : "todo" }));
  const out = sliceGroups(applyView(many, props, s, ctx), s, { doing: 12 });
  assert.deepEqual(out.groups.map((g) => [g.key, g.count, g.rows.length]), [["todo", 15, 0], ["doing", 15, 12], ["done", 0, 0]]);
});

/** Milliseconds of CPU this test file's own process has used: a busy machine stretches the clock, not this. */
const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
test("applyView on 10k rows takes 60 ms or less", () => {
  const big: Row[] = Array.from({ length: 10_000 }, (_, i) =>
    row(String(i), `Task ${i}`, { s: opts[i % 3].id, sel: opts[i % 3].id, n: i % 97, d: `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`, c: i % 2 === 0, p: [i % 2 ? "u1" : "u2"] }),
  );
  const s = spec({
    filter: where({ propId: "n", op: "gt", value: 3 }, { op: "or", children: [{ propId: "c", op: "checked" }, { propId: "p", op: "contains", value: { token: "me" } }] }),
    sorts: [{ propId: "d", dir: "desc" }, { propId: "title", dir: "asc" }],
    group: { propId: "s", hideEmpty: false, order: "asc", collapsed: [] },
    calcs: { n: "sum", d: "latest", c: "percent_checked" },
  });
  applyView(big, props, s, ctx); // warm up
  const times = Array.from({ length: 5 }, () => {
    const t = cpu();
    applyView(big, props, s, ctx);
    return cpu() - t;
  }).sort((a, b) => a - b);
  console.log(`applyView 10k: ${times[0].toFixed(1)} ms best, ${times[2].toFixed(1)} ms median`);
  assert.ok(times[0] <= 60, `best ${times[0].toFixed(1)} ms`);
});

test("switching layout keeps filters and columns; a board's own auto group goes, a chosen group stays", async () => {
  const { layoutPatch } = await import("./spec");
  const g = { propId: "s", hideEmpty: false, order: "asc" as const, collapsed: [] };
  assert.deepEqual(layoutPatch({ group: { ...g, auto: true } }, "table"), { type: "table", group: null, subGroup: null });
  assert.deepEqual(layoutPatch({ group: g }, "table"), { type: "table" });
  assert.deepEqual(layoutPatch({ group: { ...g, auto: true } }, "board"), { type: "board" });
});
