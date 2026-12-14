/* Table engine (1D): recompute order, bulk add planning, CSV, and id remapping for duplicates and templates. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { toCsv } from "../lib/csv";
import { instantiate } from "../lib/db-templates";
import { remapIds } from "../lib/props/registry";
import type { Prop, Row } from "../lib/props/types";
import { compileAll, computeRow, downstream, formulaOrder, planPeopleRows, withVolatile } from "./table-engine";

const num = (id: string, name: string): Prop => ({ id, name, type: "number", options: [], config: {}, description: null });
const f = (id: string, name: string, text: string): Prop => ({ id, name, type: "formula", options: [], config: { formula: { text } as never }, description: null });
const row = (props: Record<string, unknown>): Row => ({ id: "r", title: "", props, computed: {}, meta: { createdAt: "2026-12-01T00:00:00Z", createdBy: "u", editedAt: null, editedBy: null, number: 1 } });
const ctx = { people: new Map(), now: new Date("2026-12-14T00:00:00Z") };

// Declared out of order on purpose: c reads b, b reads a.
const props = compileAll([f("c", "C", 'prop("B") * 10'), f("b", "B", 'prop("A") + 1'), num("a", "A"), num("x", "X")]) as Prop[];

test("recompute order follows the dependencies, not the column order", () => {
  assert.deepEqual(formulaOrder(props).order.map((p) => p.id), ["b", "c"]);
  assert.deepEqual(computeRow(row({ a: 2 }), props, ctx), { b: 3, c: 30 });
});

test("only what is downstream of a changed column is dirty", () => {
  assert.deepEqual([...downstream(props, ["a"])].sort(), ["a", "b", "c"]);
  assert.deepEqual([...downstream(props, ["x"])], ["x"]);
  // A partial recompute keeps the other stored results.
  const r = { ...row({ a: 5 }), computed: { b: 3, c: 999 } };
  assert.deepEqual(computeRow(r, props, ctx, downstream(props, ["x"])), { b: 3, c: 999 });
  assert.deepEqual(computeRow(r, props, ctx, downstream(props, ["a"])), { b: 6, c: 60 });
});

test("a cycle stores an error instead of looping", () => {
  const loop = props.map((p) => (p.id === "b" ? { ...p, config: { formula: { ...p.config.formula!, deps: ["c"] } } } : p));
  const { cyclic } = formulaOrder(loop);
  assert.deepEqual([...cyclic].sort(), ["b", "c"]);
  assert.ok((computeRow(row({ a: 1 }), loop, ctx).b as { error: string }).error);
});

test("bulk add skips existing (person, month) pairs and copies only editable cells", () => {
  const cols = [
    { id: "title", type: "title" as const },
    { id: "emp", type: "person" as const },
    { id: "month", type: "date" as const },
    { id: "basic", type: "number" as const },
    { id: "net", type: "formula" as const },
    { id: "num", type: "unique_id" as const },
  ];
  const out = planPeopleRows({
    people: [
      { id: "u1", name: "Asha" },
      { id: "u2", name: "Ravi" },
      { id: "u1", name: "Asha" },
    ],
    months: ["2026-12", "2027-01"],
    props: cols,
    personPropId: "emp",
    monthPropId: "month",
    existing: [
      { person: "u1", month: "2026-11", props: { emp: ["u1"], month: "2026-11-01", basic: 50_000, net: 1, num: 4 }, createdAt: "2026-11-01T00:00:00Z" },
      { person: "u1", month: "2026-12", props: { emp: ["u1"], month: "2026-12-01", basic: 55_000 }, createdAt: "2026-12-01T00:00:00Z" },
    ],
    copyFromPrevious: true,
    skipExisting: true,
  });
  assert.equal(out.skipped, 1);
  assert.deepEqual(
    out.rows.map((r) => [r.title, r.props]),
    [
      ["Asha · Jan 2027", { basic: 55_000, emp: ["u1"], month: "2027-01-01" }],
      ["Ravi · Dec 2026", { emp: ["u2"], month: "2026-12-01" }],
      ["Ravi · Jan 2027", { emp: ["u2"], month: "2027-01-01" }],
    ],
  );
  // Run again with everything present: nothing added.
  const again = planPeopleRows({ people: [{ id: "u1", name: "Asha" }], months: ["2026-12"], props: cols, personPropId: "emp", monthPropId: "month", existing: [{ person: "u1", month: "2026-12", props: {}, createdAt: "" }], copyFromPrevious: false, skipExisting: true });
  assert.deepEqual(again, { rows: [], skipped: 1 });
});

test("CSV escapes commas, quotes and newlines, starts with a BOM and defuses formulas", () => {
  const csv = toCsv([
    ["Name", "Note", "Net"],
    ['Asha "A", K', "line 1\nline 2", 78000],
    ["=HYPERLINK(1)", "", -5],
  ]);
  assert.ok(csv.startsWith("﻿"));
  assert.equal(csv.slice(1), 'Name,Note,Net\r\n"Asha ""A"", K","line 1\nline 2",78000\r\n\'=HYPERLINK(1),,-5\r\n');
});

test("duplicating a table remaps formula ASTs onto the copy's column ids", () => {
  const ids = { a: "11111111-1111-4111-8111-111111111111", b: "22222222-2222-4222-8222-222222222222" };
  const src = compileAll([num(ids.a, "A"), f(ids.b, "B", 'prop("A") * 2')]) as Prop[];
  const map = new Map([[ids.a, "aaaaaaaa-1111-4111-8111-111111111111"], [ids.b, "bbbbbbbb-2222-4222-8222-222222222222"]]);
  const copied = remapIds(src[1].config, map);
  assert.deepEqual(copied.formula!.deps, ["aaaaaaaa-1111-4111-8111-111111111111"]);
  assert.ok(!JSON.stringify(copied.formula!.ast).includes(ids.a));
  const copyProps: Prop[] = [{ ...src[0], id: map.get(ids.a)! }, { ...src[1], id: map.get(ids.b)!, config: copied }];
  assert.deepEqual(computeRow(row({ [map.get(ids.a)!]: 21 }), copyProps, ctx), { [map.get(ids.b)!]: 42 });
});

test("instantiate moves view specs and formula ASTs onto new ids, leaving formats alone", () => {
  let n = 0;
  const out = instantiate(
    {
      icon: null,
      props: [
        { id: "month", name: "Month", type: "date", config: { date: { format: "month", time: "none", range: false } } },
        { id: "net", name: "Net", type: "formula", config: { formula: { text: "1", ast: { k: "prop", name: "Month", id: "month" }, deps: ["month"] } } },
      ],
      views: [{ name: "By month", spec: { group: { propId: "month", bucket: "month", order: "desc", hideEmpty: false, collapsed: [] }, calcs: { net: "sum" }, sorts: [{ propId: "month", dir: "asc" }] } }],
    },
    () => `id${++n}`,
  );
  assert.equal(out.props[0].config.date!.format, "month");
  assert.deepEqual(out.props[1].config.formula!.deps, ["id1"]);
  assert.deepEqual(out.props[1].config.formula!.ast, { k: "prop", name: "Month", id: "id1" });
  assert.deepEqual(out.views[0].spec.group, { propId: "id1", bucket: "month", order: "desc", hideEmpty: false, collapsed: [] });
  assert.deepEqual(out.views[0].spec.calcs, { id2: "sum" });
  assert.deepEqual(out.views[0].spec.sorts, [{ propId: "id1", dir: "asc" }]);
});

test("volatile formulas (and what reads them) are never stored, only filled in on read", () => {
  const vp = compileAll([num("a", "A"), f("v", "V", "year(today())"), f("w", "W", 'prop("V") + prop("A")')]) as Prop[];
  assert.equal(vp.find((p) => p.id === "v")!.config.formula!.volatile, true);
  assert.deepEqual(computeRow({ ...row({ a: 1 }), computed: { v: 1999 } }, vp, ctx), {});
  assert.deepEqual(withVolatile([row({ a: 1 })], vp, ctx)[0].computed, { v: 2026, w: 2027 });
});
