import assert from "node:assert/strict";
import { test } from "node:test";
import { nextName, pageScope, parseCalc, resolveTable, showValue, solveCalcs, stringifyCalc, tableRefs, type CalcBlock, type CalcConfig } from "./index";
import { compile, evaluate } from "../formula";

const inp = (id: string, name: string, value: number, extra: Partial<CalcConfig> = {}): CalcBlock => ({ id, cfg: { ...parseCalc("{}"), name, value, ...extra } });
const fx = (id: string, name: string, formula: string): CalcBlock => ({ id, cfg: { ...parseCalc("{}"), name, mode: "formula", formula } });
const val = (blocks: CalcBlock[], id: string, tables?: Parameters<typeof solveCalcs>[1]) => solveCalcs(blocks, tables).get(id)!;

const CHAIN = (price = 100, qty = 3): CalcBlock[] => [
  inp("p", "Price", price),
  inp("q", "Qty", qty, { input: "slider", min: 1, max: 10 }),
  fx("s", "Subtotal", "Price * Qty"),
  fx("t", "Tax", "Subtotal * 0.18"),
  fx("T", "Total", "{Subtotal} + prop(\"Tax\")"),
];

test("a chain recomputes when an input changes", () => {
  const a = solveCalcs(CHAIN());
  assert.deepEqual(["s", "t", "T"].map((id) => a.get(id)!.value), [300, 54, 354]);
  const b = solveCalcs(CHAIN(100, 5));
  assert.deepEqual(["s", "t", "T"].map((id) => b.get(id)!.value), [500, 90, 590]);
  assert.deepEqual(a.get("T")!.deps.sort(), ["s", "t"]);
});

test("block order on the page doesn't matter", () => {
  const rev = CHAIN().reverse();
  assert.equal(val(rev, "T").value, 354);
});

test("names resolve bare, in braces and case-insensitively, with spaces in braces", () => {
  const blocks = [inp("a", "Unit price", 4), fx("b", "Double", "{Unit price} * 2"), fx("c", "Same", "double + {UNIT PRICE}")];
  assert.equal(val(blocks, "b").value, 8);
  assert.equal(val(blocks, "c").value, 12);
});

test("cycles are found and named; blocks that read them show an error", () => {
  const blocks = [fx("a", "A", "B + 1"), fx("b", "B", "C + 1"), fx("c", "C", "A + 1"), fx("d", "D", "A * 2"), inp("e", "E", 5), fx("f", "F", "E * 2")];
  const r = solveCalcs(blocks);
  for (const id of ["a", "b", "c"]) assert.match(r.get(id)!.error!, /in a circle: .*A.*›.*B.*›.*C.*›.*A|in a circle/);
  assert.match(r.get("d")!.error!, /A has an error/);
  assert.equal(r.get("f")!.value, 10); // unrelated blocks are fine
  assert.match(val([fx("x", "X", "X + 1")], "x").error!, /can't read itself/);
});

test("errors: unknown names, bad types, repeats, empty formulas", () => {
  assert.match(val([fx("a", "A", "Nope + 1")], "a").error!, /nothing called "Nope"/);
  assert.match(val([inp("a", "A", 1), fx("b", "B", "1 / (A - 1)")], "b").error!, /ivided by zero/);
  const dup = solveCalcs([inp("a", "A", 1), inp("b", "a", 2), fx("c", "C", "A + 1")]);
  assert.equal(dup.get("c")!.value, 2); // the first A wins
  assert.match(dup.get("b")!.error ?? "", /already called/);
  assert.match(val([fx("a", "A", "  ")], "a").error!, /Type a formula/);
  const txt = solveCalcs([inp("a", "T", 0, { input: "text", value: "hi" }), fx("b", "B", "T * 2")]);
  assert.match(txt.get("b")!.error!, /needs a number|use toNumber/);
});

test("types flow through the chain: toggles, text, lists", () => {
  const blocks = [
    inp("a", "On", 0, { input: "toggle", value: true }),
    inp("n", "Who", 0, { input: "text", value: "Asha" }),
    fx("b", "Msg", 'if(On, "Hello " + Who, "Bye")'),
    fx("c", "Xs", "sequence(1, 4)"),
    fx("d", "Squares", "map(Xs, current ^ 2)"),
    fx("e", "Sum", "sum(Squares)"),
    fx("f", "Peak", "max(Squares) - min(Xs)"),
  ];
  const r = solveCalcs(blocks);
  assert.equal(r.get("b")!.value, "Hello Asha");
  assert.deepEqual(r.get("d")!.value, [1, 4, 9, 16]);
  assert.equal(r.get("e")!.value, 30);
  assert.equal(r.get("f")!.value, 15);
});

test("a chain of the new maths functions", () => {
  const r = solveCalcs([inp("a", "Rate", 0.06), inp("y", "Years", 10), fx("b", "Grown", "compound(1000, Rate, Years)"), fx("c", "Gain", "percentChange(1000, Grown)"), fx("d", "Root", "solve(current ^ 2 - Gain, 5)")]);
  assert.ok(Math.abs((r.get("b")!.value as number) - 1790.847696) < 1e-5);
  assert.ok(Math.abs((r.get("d")!.value as number) - Math.sqrt(r.get("c")!.value as number)) < 1e-7);
});

test("tables: refs found, values read through the supplied reader only", () => {
  const f = fx("a", "Total", 'sum(column("Expenses", "Amount")) / rowCount("Expenses")');
  const c = compile(f.cfg.formula, [], { page: true });
  assert.deepEqual(tableRefs(c.ast), ["Expenses"]);
  const tables = { column: (t: string, p: string) => (t === "Expenses" && p === "Amount" ? [10, 20, 30] : (() => { throw new Error(`No table called ${t}.`); })()), rows: () => 3 };
  assert.equal(val([f], "a", tables).value, 20);
  assert.match(val([f], "a").error!, /page calculations/); // no reader: nothing leaks
  assert.match(val([fx("b", "B", 'sum(column("Secret", "X"))')], "b", tables).error!, /No table called Secret/);
});

test("graph scope reads page values", () => {
  const blocks = [inp("a", "A", 2), fx("b", "B", "A * 3")];
  const s = solveCalcs(blocks);
  const { props, row } = pageScope(blocks, s);
  const c = compile("A * sin(x) + B", props, { bareNames: true, vars: { x: { k: "number" } } });
  assert.deepEqual(c.errors, []);
  assert.ok(Math.abs((evaluate(c.ast, { row, props, vars: { x: Math.PI / 2 } }) as number) - 8) < 1e-12);
});

test("config parsing survives junk; names; display", () => {
  assert.equal(parseCalc("not json").mode, "input");
  assert.equal(parseCalc('{"input":"zzz","step":-4}').input, "number");
  assert.equal(parseCalc('{"step":-4}').step, 1);
  const c = parseCalc(stringifyCalc({ ...parseCalc("{}"), name: "X", input: "toggle", value: true }));
  assert.deepEqual([c.name, c.input, c.value], ["X", "toggle", true]);
  assert.equal(nextName(["Calc1", "calc2", "Price"]), "Calc3");
  assert.equal(showValue(1234.5, { unit: "kg" }), "1234.5 kg");
  assert.equal(showValue(0.25, { unit: "", format: { kind: "percent" } }), "25%");
  assert.equal(showValue([1, 2, 3, 4, 5, 6, 7], { unit: "" }), "[1, 2, 3, 4, 5, 6, … 7 items]");
  assert.equal(showValue(null, { unit: "" }), "");
});

test("resolveTable: by id, by unique title, ambiguous titles are an error", () => {
  const t = [{ id: "a1", title: "Inline table" }, { id: "b2", title: "Inline table" }, { id: "c3", title: "Expenses" }];
  assert.deepEqual(resolveTable(t, "B2"), { table: t[1] });
  assert.deepEqual(resolveTable(t, " expenses "), { table: t[2] });
  assert.deepEqual(resolveTable(t, "Inline table"), { error: "More than one table is called Inline table — pick it from the list." });
  assert.equal(resolveTable(t, "Nope"), null);
});

test("a direct expression needs no input variables, and no name", () => {
  assert.equal(val([fx("a", "Calc1", "12*4+3")], "a").value, 51);
  assert.equal(val([fx("a", "", "12*4+3")], "a").value, 51);
  assert.equal(val([fx("a", "", "sqrt(16) + 2^3")], "a").value, 12);
});

test("an error carries the engine's fix; yes/no results read Yes and No", () => {
  const r = val([inp("a", "Unit price", 5), inp("b", "Qty", 3), fx("c", "Total", "Unit price * Qty")], "c");
  assert.deepEqual(r.fix, { start: 0, end: 10, text: "{Unit price}" });
  assert.equal(val([inp("a", "Unit price", 5), inp("b", "Qty", 3), fx("c", "Total", "{Unit price} * Qty")], "c").value, 15);
  assert.equal(val([inp("b", "Qty", 3), fx("c", "Total", "Qty * 2")], "c").fix, undefined); // a one-word name needs no braces
  assert.equal(showValue(true, { unit: "" }), "Yes");
  assert.equal(showValue([true, false], { unit: "" }), "[Yes, No]");
});
