/* 7.2 audit fixes: TB-4 logic 3 (past/next N days), TB-3 logic 11 (Save/Reset), logic 12 (broken filters), TB-8 board column total. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyView, relativeRange, type ViewCtx } from "./apply";
import { brokenConditions, sharedChanged, splitViewPatch, withoutBroken } from "./draft";
import { defaultSpec, readViewSpec, type ViewSpec } from "./spec";

const ctx: ViewCtx = { me: "u", timeZone: "Asia/Kolkata", weekStart: "monday", now: new Date("2026-03-10T06:00:00Z") };
const props = [
  { id: "t", name: "Name", type: "title" as const, options: [] },
  { id: "s", name: "Status", type: "select" as const, options: [{ id: "a", name: "A", color: "gray" as const }] },
  { id: "h", name: "Hours", type: "number" as const, options: [] },
];
const saved: ViewSpec = readViewSpec(defaultSpec(), props);

test("Past 7 days is today and the 6 before; Next 7 days is today and the 6 after", () => {
  assert.deepEqual(relativeRange("past_days", ctx, 7), ["2026-03-04", "2026-03-10"]);
  assert.deepEqual(relativeRange("next_days", ctx, 7), ["2026-03-10", "2026-03-16"]);
  assert.deepEqual(relativeRange("past_days", ctx, 1), ["2026-03-10", "2026-03-10"]);
});

test("filter, sort, group, visible fields and layout are held for Save; widths and collapsed groups are not", () => {
  const is = (patch: Partial<ViewSpec>, base = saved) => sharedChanged(base, { ...base, ...patch });
  assert.equal(is({ filter: { op: "and", children: [{ propId: "s", op: "is", value: "a" }] } }), true);
  assert.equal(is({ sorts: [{ propId: "h", dir: "asc" }] }), true);
  assert.equal(is({ group: { propId: "s", hideEmpty: false, order: "asc", collapsed: [] } }), true);
  assert.equal(is({ props: saved.props.map((p) => (p.id === "h" ? { ...p, visible: false } : p)) }), true);
  assert.equal(is({ type: "board" }), true);
  assert.equal(is({ props: saved.props.map((p) => ({ ...p, width: 300 })) }), false);
  assert.equal(is({ rowHeight: "tall" }), false);
  const g: ViewSpec = { ...saved, group: { propId: "s", hideEmpty: false, order: "asc", collapsed: [] } };
  assert.equal(is({ group: { ...g.group!, collapsed: ["a"] } }, g), false);
  // A new board groups itself (BoardView): that is not somebody's unsaved change.
  assert.equal(is({ group: { propId: "s", hideEmpty: false, order: "asc", collapsed: [], auto: true } }), false);
  // jsonb reorders keys inside a filter value.
  const a: ViewSpec = { ...saved, filter: { op: "and", children: [{ propId: "h", op: "relative", value: { relative: "past_days", n: 7 } }] } };
  const b: ViewSpec = { ...saved, filter: { op: "and", children: [{ propId: "h", op: "relative", value: { n: 7, relative: "past_days" } }] } };
  assert.equal(sharedChanged(a, b), false);
});

test("a change saved at once never carries the unsaved draft with it", () => {
  const draft: ViewSpec = { ...saved, sorts: [{ propId: "h", dir: "asc" }] };
  const resize = splitViewPatch(saved, draft, { props: saved.props.map((p) => (p.id === "h" ? { ...p, width: 300 } : p)) });
  assert.deepEqual(resize.save?.sorts, []);
  assert.equal(resize.save?.props.find((p) => p.id === "h")?.width, 300);
  assert.deepEqual(resize.next.sorts, draft.sorts);
  const filter = splitViewPatch(saved, saved, { sorts: [{ propId: "h", dir: "asc" }] });
  assert.equal(filter.save, null);
  // A column just added with Insert left/right is placed at once.
  const inserted = splitViewPatch(saved, draft, { props: [{ id: "new", visible: true }, ...saved.props] });
  assert.ok(inserted.save?.props.some((p) => p.id === "new"));
  assert.deepEqual(inserted.save?.sorts, []);
});

test("conditions on a deleted field are counted and can be removed; the rest stay", () => {
  const filter = { op: "and" as const, children: [{ propId: "gone", op: "is" as const, value: "x" }, { op: "or" as const, children: [{ propId: "gone", op: "empty" as const }] }, { propId: "s", op: "is" as const, value: "a" }] };
  const ids = new Set(props.map((p) => p.id));
  assert.deepEqual(brokenConditions({ filter }, ids), ["gone", "gone"]);
  assert.deepEqual(withoutBroken(filter, ids).children, [{ propId: "s", op: "is", value: "a" }]);
  assert.deepEqual(brokenConditions(null, ids), []);
});

test("a board column total is computed per group, and dropped with its field", () => {
  const rows = [1, 2, 4].map((n, i) => ({ id: String(i), title: "r", props: { s: i ? "a" : null, h: n } }));
  const spec: ViewSpec = { ...saved, type: "board", group: { propId: "s", hideEmpty: false, order: "asc", collapsed: [] }, columnTotal: { propId: "h", fn: "sum" } };
  const res = applyView(rows, props, spec, ctx);
  assert.deepEqual(res.groups.map((g) => [g.key, g.total]), [["a", 6], ["", 1]]);
  assert.deepEqual(readViewSpec(spec, props).columnTotal, { propId: "h", fn: "sum" });
  assert.equal(readViewSpec(spec, props.filter((p) => p.id !== "h")).columnTotal, undefined);
});
