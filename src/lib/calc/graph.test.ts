import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGraph, graphTableRefs, parseGraph, DEFAULT_GRAPH, type GraphConfig } from "./graph";
import { parseCalc, solveCalcs, type CalcBlock } from "./index";

const inp = (id: string, name: string, value: number): CalcBlock => ({ id, cfg: { ...parseCalc("{}"), name, value } });
const fx = (id: string, name: string, formula: string): CalcBlock => ({ id, cfg: { ...parseCalc("{}"), name, mode: "formula", formula } });
const graph = (over: Partial<GraphConfig>, blocks: CalcBlock[] = [], tables?: Parameters<typeof buildGraph>[3]) => buildGraph({ ...DEFAULT_GRAPH, mode: "function", ...over }, blocks, solveCalcs(blocks, tables), tables);

test("y = A * sin(x) over a range follows the page variable", () => {
  const cfg = { x: { mode: "range" as const, min: "0", max: "2 * pi()", points: 5, expr: "" }, series: [{ name: "wave", y: "A * sin(x)" }] };
  const a = graph(cfg, [inp("a", "A", 2)]);
  assert.equal(a.error, null);
  assert.equal(a.xKind, "number");
  assert.equal(a.rows.length, 5);
  assert.ok(Math.abs((a.rows[1].s0 as number) - 2) < 1e-12);
  assert.ok(Math.abs((a.rows[3].s0 as number) + 2) < 1e-12);
  const b = graph(cfg, [inp("a", "A", 5)]);
  assert.ok(Math.abs((b.rows[1].s0 as number) - 5) < 1e-12); // change A, the graph changes
  assert.equal(a.series[0].name, "wave");
});

test("points where the formula fails become gaps, not a broken graph", () => {
  const g = graph({ x: { mode: "range", min: "-1", max: "1", points: 3, expr: "" }, series: [{ name: "", y: "1 / x" }] });
  assert.deepEqual(g.rows.map((r) => r.s0), [-1, null, 1]);
  assert.equal(g.series[0].error, null);
  const bad = graph({ series: [{ name: "", y: "ln(x) * 0 + sqrt(-1 - x ^ 2)" }] });
  assert.ok(bad.series[0].error);
});

test("list mode: a page list against another, and map over x", () => {
  const blocks = [fx("d", "Days", "sequence(1, 4)"), fx("s", "Sales", "map(Days, current * 10)")];
  const g = graph({ type: "bar", x: { mode: "list", min: "", max: "", points: 2, expr: "Days" }, series: [{ name: "Sales", y: "Sales" }, { name: "Half", y: "map(x, current / 2)" }] }, blocks);
  assert.equal(g.error, null);
  assert.deepEqual(g.rows.map((r) => [r.x, r.s0, r.s1]), [[1, 10, 0.5], [2, 20, 1], [3, 30, 1.5], [4, 40, 2]]);
  const off = graph({ x: { mode: "list", min: "", max: "", points: 2, expr: "Days" }, series: [{ name: "", y: "[1, 2]" }] }, blocks);
  assert.match(off.series[0].error!, /2 values but x has 4/);
});

test("a list variable in range mode is plotted against 1, 2, 3", () => {
  const g = graph({ series: [{ name: "", y: "Sales" }] }, [fx("s", "Sales", "[5, 7, 6]")]);
  assert.deepEqual(g.rows.map((r) => [r.x, r.s0]), [[1, 5], [2, 7], [3, 6]]);
});

test("table columns: categories on x, numbers on y, only through the reader", () => {
  const tables = { column: (t: string, p: string) => (t === "Expenses" ? (p === "Category" ? ["Rent", "Food"] : [900, 300]) : (() => { throw new Error(`There is no table called "${t}" that you can open.`); })()), rows: () => 2 };
  const cfg = { type: "bar" as const, x: { mode: "list" as const, min: "", max: "", points: 2, expr: 'column("Expenses", "Category")' }, series: [{ name: "Amount", y: 'column("Expenses", "Amount")' }] };
  const g = graph(cfg, [], tables);
  assert.equal(g.xKind, "category");
  assert.deepEqual(g.rows, [{ x: "Rent", s0: 900 }, { x: "Food", s0: 300 }]);
  assert.deepEqual(g.tables, ["Expenses"]);
  assert.deepEqual(graphTableRefs(parseGraph(JSON.stringify(cfg))), ["Expenses"]);
  const none = graph({ ...cfg, x: { ...cfg.x, expr: 'column("Secret", "Category")' } }, [], tables);
  assert.match(none.error!, /no table called "Secret"/);
});

test("errors and limits", () => {
  assert.match(graph({ x: { mode: "range", min: "A", max: "5", points: 10, expr: "" } }).error!, /Start of x/);
  assert.match(graph({ x: { mode: "range", min: "1", max: "1", points: 10, expr: "" } }).error!, /same/);
  assert.match(graph({ x: { mode: "list", min: "", max: "", points: 2, expr: "5" } }).error!, /must be a list/);
  assert.match(graph({ series: [{ name: "", y: "" }] }).series[0].error!, /Type a formula/);
  assert.equal(graph({ x: { mode: "range", min: "0", max: "1", points: 99999, expr: "" } }).rows.length <= 500, true);
  assert.equal(parseGraph("junk").series.length, 1);
  assert.equal(parseGraph('{"type":"pie","series":[]}').type, "line");
  assert.equal(parseGraph(JSON.stringify({ series: Array.from({ length: 20 }, () => ({ y: "x" })) })).series.length, 8);
  // work caps hold inside a graph: a heavy y becomes a series error, not a hang
  const t0 = Date.now();
  const heavy = graph({ x: { mode: "range", min: "0", max: "1", points: 500, expr: "" }, series: [{ name: "", y: "integrate(integrate(integrate(x + current, 0, 1, 2000), 0, 1, 2000), 0, 1, 2000)" }] });
  assert.ok(heavy.series[0].error);
  assert.ok(Date.now() - t0 < 8000);
});

const TABLE = {
  rows: () => 4,
  column: (_t: string, p: string) => {
    const c = ({ Region: ["N", "S", "N", "S"], Price: [10, 20, 30, 40], Qty: [1, 2, 3, 4] } as Record<string, unknown[]>)[p];
    if (!c) throw new Error(`"t" has no property called "${p}".`);
    return c;
  },
} as unknown as Parameters<typeof buildGraph>[3];
const data = (source: Partial<GraphConfig["source"]>, over: Partial<GraphConfig> = {}) => buildGraph({ ...DEFAULT_GRAPH, mode: "data", source: { ...DEFAULT_GRAPH.source, table: "t", ...source }, ...over }, [], new Map(), TABLE);

test("a data graph plots chosen columns row by row, and nothing (no error) until columns are chosen", () => {
  assert.equal(data({}).error, null);
  assert.equal(data({}).series.length, 0);
  const g = data({ x: "Qty", ys: ["Price"] });
  assert.equal(g.xKind, "number");
  assert.deepEqual(g.rows.map((r) => [r.x, r.s0]), [[1, 10], [2, 20], [3, 30], [4, 40]]);
});

test("a data graph applies sum/avg/min/max/count per x label and plots a column expression", () => {
  const by = (op: GraphConfig["source"]["op"]) => data({ x: "Region", ys: ["Price"], op }).rows.map((r) => [r.x, r.s0]);
  assert.deepEqual(by("sum"), [["N", 40], ["S", 60]]);
  assert.deepEqual(by("avg"), [["N", 20], ["S", 30]]);
  assert.deepEqual(by("min"), [["N", 10], ["S", 20]]);
  assert.deepEqual(by("max"), [["N", 30], ["S", 40]]);
  assert.deepEqual(by("count"), [["N", 2], ["S", 2]]);
  const e = data({ x: "Region", expr: "{Price} * {Qty}", op: "sum" });
  assert.deepEqual(e.rows.map((r) => r.s0), [100, 200]);
  assert.equal(data({ x: "Region", ys: ["Nope"] }).error === null, false);
});

test("graphTableRefs and parseGraph: data mode reads the table, older graphs stay formula graphs", () => {
  assert.deepEqual(graphTableRefs({ ...DEFAULT_GRAPH, source: { ...DEFAULT_GRAPH.source, table: "abc" } }), ["abc"]);
  assert.equal(parseGraph("{}").mode, "function");
  assert.equal(parseGraph(JSON.stringify(DEFAULT_GRAPH)).mode, "data");
});

test("a series error carries the engine's fix", () => {
  const g = graph({ series: [{ name: "", y: "Unit price * x" }] }, [inp("a", "Unit price", 2)]);
  assert.deepEqual(g.series[0].fix, { start: 0, end: 10, text: "{Unit price}" });
});
