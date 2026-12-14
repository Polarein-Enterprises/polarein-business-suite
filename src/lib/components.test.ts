import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop, Row } from "./db-props";
import { agenda, doneProgress, filterRows, groupRows, measure, myTasks, parseConfig, stringifyConfig, stripIds, tocOf } from "./components";

const status: Prop = { id: "st", name: "Status", type: "status", options: [{ id: "todo", name: "To do", color: "gray" }, { id: "doing", name: "In progress", color: "blue" }, { id: "done", name: "Done", color: "green" }] };
const hours: Prop = { id: "h", name: "Hours", type: "number", options: [] };
const who: Prop = { id: "who", name: "Assignee", type: "person", options: [] };
const due: Prop = { id: "due", name: "Due", type: "date", options: [] };
const props = [{ id: "title", name: "Name", type: "title", options: [] } as Prop, status, hours, who, due];
const row = (id: string, p: Record<string, unknown>): Row => ({ id, title: id, props: p });
const rows = [
  row("a", { st: "todo", h: 2, who: ["me"], due: "2026-12-10" }),
  row("b", { st: "done", h: 3, who: ["me"], due: "2026-12-14" }),
  row("c", { st: "doing", h: 5, who: ["you"], due: "2026-12-20" }),
  row("d", { h: "x" }),
];

test("parseConfig falls back to defaults for junk and keeps what fits", () => {
  assert.equal(parseConfig("not json").measure, "count");
  assert.equal(parseConfig('{"tableId":"nope","limit":9999,"chart":"radar"}').tableId, null);
  const c = parseConfig('{"tableId":"0b0e5a8e-1b1c-4d6e-9f00-000000000001","limit":9999,"chart":"radar","filters":[{"propId":"st","op":"equals","value":"done"},{"propId":"st","op":"drop"}]}');
  assert.equal(c.tableId, "0b0e5a8e-1b1c-4d6e-9f00-000000000001");
  assert.equal(c.limit, 200);
  assert.equal(c.chart, "bar");
  assert.equal(parseConfig(`{"chart":"pie"}`).chart, "pie");
  assert.deepEqual(c.filters, [{ propId: "st", op: "equals", value: "done" }]);
  assert.equal(stringifyConfig({ ...parseConfig("{}"), title: "Hi" }), '{"title":"Hi"}');
});

test("filters resolve me and today", () => {
  const mine = filterRows(rows, props, { filters: [{ propId: "who", op: "equals", value: "@me" }], sort: null }, "me", "2026-12-14");
  assert.deepEqual(mine.map((r) => r.id), ["a", "b"]);
  const today = filterRows(rows, props, { filters: [{ propId: "due", op: "equals", value: "@today" }], sort: null }, "me", "2026-12-14");
  assert.deepEqual(today.map((r) => r.id), ["b"]);
});

test("KPI maths: count, sum, average, min, max skip non-numbers", () => {
  assert.equal(measure(rows, "count", undefined), 4);
  assert.equal(measure(rows, "sum", hours), 10);
  assert.equal(measure(rows, "avg", hours), 10 / 3);
  assert.equal(measure(rows, "min", hours), 2);
  assert.equal(measure(rows, "max", hours), 5);
  assert.equal(measure([], "avg", hours), null);
  assert.equal(measure([], "sum", hours), 0);
});

test("chart groups keep option order and put empty last", () => {
  const g = groupRows(rows, props, "st", "count", null);
  assert.deepEqual(g.map((x) => [x.label, x.value]), [["To do", 1], ["In progress", 1], ["Done", 1], ["No value", 1]]);
  const summed = groupRows(rows, props, "st", "sum", "h");
  assert.deepEqual(summed.map((x) => x.value), [2, 5, 3, 0]);
  const people = groupRows(rows, props, "who", "count", null, [{ id: "me", name: "Me" }]);
  assert.deepEqual(people.map((x) => [x.label, x.value]), [["Me", 2], ["Former member", 1], ["No value", 1]]);
  const byMonth = groupRows(rows, props, "due", "count", null);
  assert.deepEqual(byMonth.map((x) => [x.label, x.value]), [["Dec 2026", 3], ["No value", 1]]);
});

test("progress counts Done-like options and floors", () => {
  assert.deepEqual(doneProgress(rows, props), { done: 1, total: 4, percent: 25 });
  assert.deepEqual(doneProgress([], props).percent, null);
  assert.equal(doneProgress(rows, [hours]).percent, null);
});

test("my tasks: assigned to me, not done, earliest due first", () => {
  const t = myTasks([{ id: "t1", title: "Tasks", props, rows }, { id: "t2", title: "No status", props: [who], rows: [row("z", { who: ["me"] })] }], "me", "2026-12-14");
  assert.deepEqual(t.map((x) => [x.id, x.overdue, x.status]), [["a", true, "To do"]]);
});

test("agenda groups the next days", () => {
  const a = agenda(rows, "due", 7, "2026-12-14");
  assert.deepEqual(a.map((d) => [d.day, d.rows.map((r) => r.id)]), [["2026-12-14", ["b"]], ["2026-12-20", ["c"]]]);
});

test("toc and stripIds walk children", () => {
  const blocks = [
    { id: "1", type: "heading", props: { level: 2 }, content: [{ type: "text", text: "Intro" }], children: [{ id: "2", type: "heading", props: { level: 3 }, content: [{ type: "text", text: "Sub" }] }] },
    { id: "3", type: "paragraph", content: [] },
  ];
  assert.deepEqual(tocOf(blocks), [{ id: "1", level: 2, text: "Intro" }, { id: "2", level: 3, text: "Sub" }]);
  assert.equal(JSON.stringify(stripIds(blocks)).includes('"id"'), false);
});
