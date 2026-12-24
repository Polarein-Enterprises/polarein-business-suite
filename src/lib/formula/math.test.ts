import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMath, buildPage } from "./math";
import { compile, evaluate, FUNCS, type FValue } from "./index";

const tested: string[] = [];
const go = (text: string, opts: Parameters<typeof compile>[2] = {}, ctx: Partial<Parameters<typeof evaluate>[1]> = {}): FValue | { error: string } => {
  tested.push(text);
  const c = compile(text, [], opts);
  if (c.errors.length) throw new Error(`${text}: ${c.errors[0].message}`);
  return evaluate(c.ast, { row: { id: "r", title: "", props: {} }, props: [], ...ctx });
};
const run = (text: string): FValue => {
  const v = go(text);
  if (v !== null && typeof v === "object" && "error" in v) throw new Error(`${text}: ${v.error}`);
  return v as FValue;
};
const err = (text: string): string => {
  const v = go(text) as { error?: string };
  assert.ok(v && typeof v === "object" && "error" in v, `${text} should fail`);
  return v.error!;
};
const near = (text: string, want: number, tol = 1e-9) => {
  const v = run(text) as number;
  assert.ok(Math.abs(v - want) <= tol * Math.max(1, Math.abs(want)), `${text} = ${v}, wanted ${want}`);
};

test("trig, logs, angles", () => {
  near("sin(0)", 0);
  near("sin(radians(30))", 0.5);
  near("cos(pi())", -1);
  near("tan(radians(45))", 1);
  near("asin(1)", Math.PI / 2);
  near("acos(0)", Math.PI / 2);
  near("atan(1)", Math.PI / 4);
  near("atan2(1, -1)", (3 * Math.PI) / 4);
  near("sinh(1)", Math.sinh(1));
  near("cosh(1)", Math.cosh(1));
  near("tanh(0.5)", Math.tanh(0.5));
  near("asinh(1)", Math.asinh(1));
  near("acosh(2)", Math.acosh(2));
  near("atanh(0.5)", Math.atanh(0.5));
  near("degrees(pi())", 180);
  near("radians(180)", Math.PI);
  near("log(1000)", 3);
  near("log(8, 2)", 3);
  near("log(e())", Math.LOG10E);
  assert.match(err("asin(2)"), /isn't a number/);
  assert.match(err("log(0)"), /too large|isn't a number/);
});

test("rounding and mapping", () => {
  assert.equal(run("trunc(-2.7)"), -2);
  assert.equal(run("roundTo(1.005, 2)"), 1.01);
  assert.equal(run("roundTo(-2.5)"), -3);
  assert.equal(run("roundTo(1234, -2)"), 1200);
  assert.equal(run("roundTo(1e-7, 3)"), 0);
  near("hypot(3, 4)", 5);
  near("hypot([3, 4, 12])", 13);
  assert.equal(run("clamp(15, 0, 10)"), 10);
  assert.equal(run("clamp(-5, 0, 10)"), 0);
  assert.equal(run("clamp(5, 0, 10)"), 5);
  assert.match(err("clamp(1, 5, 0)"), /larger than max/);
  assert.equal(run("lerp(10, 20, 0.25)"), 12.5);
  assert.equal(run("mapRange(5, 0, 10, 0, 100)"), 50);
  assert.equal(run("mapRange(0, -1, 1, 0, 10)"), 5);
  assert.match(err("mapRange(1, 2, 2, 0, 1)"), /same/);
  assert.equal(run("percent(25, 200)"), 12.5);
  assert.equal(run("percentOf(18, 500)"), 90);
  assert.equal(run("percentChange(80, 100)"), 25);
  assert.equal(run("percentChange(-50, -25)"), 50);
  assert.match(err("percent(1, 0)"), /zero/);
  assert.match(err("percentChange(0, 5)"), /from 0/);
});

test("whole numbers", () => {
  assert.equal(run("factorial(0)"), 1);
  assert.equal(run("factorial(10)"), 3628800);
  assert.ok((run("factorial(170)") as number) > 7e306);
  assert.match(err("factorial(171)"), /above 170/);
  assert.match(err("factorial(-1)"), /whole number/);
  assert.match(err("factorial(2.5)"), /whole number/);
  assert.equal(run("gcd(12, 18)"), 6);
  assert.equal(run("gcd(12, 18, 27)"), 3);
  assert.equal(run("gcd([48, 36])"), 12);
  assert.equal(run("lcm(4, 6)"), 12);
  assert.equal(run("lcm(2, 3, 4)"), 12);
  assert.equal(run("lcm(0, 5)"), 0);
  assert.equal(run("combin(5, 2)"), 10);
  assert.equal(run("combin(52, 5)"), 2598960);
  assert.equal(run("combin(5, 0)"), 1);
  assert.match(err("combin(2, 5)"), /larger than n/);
  assert.equal(run("permut(5, 2)"), 20);
  assert.equal(run("permut(5, 0)"), 1);
  assert.match(err("permut(2, 5)"), /larger than n/);
  assert.deepEqual([0, 1, 2, 3, 4, 17, 91, 97].map((n) => run(`isPrime(${n})`)), [false, false, true, true, false, true, false, true]);
  assert.equal(run("isPrime(999999999989)"), true);
  assert.equal(run("isPrime(999999937 * 1009)"), false);
  assert.match(err("isPrime(1e16)"), /above/);
});

test("random is volatile and in range", () => {
  assert.equal(compile("random()", []).volatile, true);
  assert.equal(compile("randomBetween(1, 6)", []).volatile, true);
  for (let i = 0; i < 200; i++) {
    const r = run("random()") as number, d = run("randomBetween(3, 5)") as number;
    assert.ok(r >= 0 && r < 1);
    assert.ok([3, 4, 5].includes(d));
  }
  assert.equal(run("randomBetween(2, 2)"), 2);
  assert.match(err("randomBetween(5, 1)"), /larger/);
});

test("statistics", () => {
  assert.equal(run("product(2, 3, 4)"), 24);
  assert.equal(run("product([1, 2, 3], 4)"), 24);
  assert.equal(run("count(1, [2, 3], [])"), 3);
  assert.equal(run("countIf([1, 5, 9], current > 3)"), 2);
  assert.equal(run("sumIf([1, 5, 9], current > 3)"), 14);
  assert.equal(run("averageIf([1, 5, 9], current > 3)"), 7);
  assert.equal(run("averageIf([1, 5, 9], current > 30)"), null);
  near("variance(2, 4, 4, 4, 5, 5, 7, 9)", 32 / 7);
  near("variancep(2, 4, 4, 4, 5, 5, 7, 9)", 4);
  near("stdev([2, 4, 4, 4, 5, 5, 7, 9])", Math.sqrt(32 / 7));
  near("stdevp([2, 4, 4, 4, 5, 5, 7, 9])", 2);
  assert.match(err("stdev(1)"), /at least 2/);
  assert.equal(run("mode(1, 2, 2, 3, 3)"), 2);
  assert.equal(run("mode([])"), null);
  assert.equal(run("range([3, 9, 1])"), 8);
  assert.equal(run("percentile([1, 2, 3, 4, 5], 50)"), 3);
  assert.equal(run("percentile([1, 2, 3, 4], 25)"), 1.75);
  assert.match(err("percentile([1, 2], 120)"), /0 to 100/);
  near("correl([1, 2, 3, 4], [2, 4, 6, 8])", 1);
  near("correl([1, 2, 3], [3, 2, 1])", -1);
  assert.match(err("correl([1, 2], [1])"), /same length/);
});

test("lists of numbers", () => {
  assert.deepEqual(run("cumulativeSum([1, 2, 3, 4])"), [1, 3, 6, 10]);
  assert.deepEqual(run("sequence(1, 5)"), [1, 2, 3, 4, 5]);
  assert.deepEqual(run("sequence(10, 0, -5)"), [10, 5, 0]);
  assert.deepEqual(run("sequence(0, 1, 0.1)"), [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
  assert.deepEqual(run("sequence(5, 1)"), []);
  assert.match(err("sequence(1, 5, 0)"), /can't be 0/);
  assert.match(err("sequence(0, 100000)"), /limit is 500/);
  assert.deepEqual(run("linspace(0, 1, 5)"), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(run("linspace(3, 9, 1)"), [3]);
  assert.match(err("linspace(0, 1, 501)"), /above 500/);
  assert.equal(run("dot([1, 2, 3], [4, 5, 6])"), 32);
  assert.match(err("dot([1], [1, 2])"), /same length/);
  assert.equal(run("polynomial([2, 0, -1], 3)"), 17);
  assert.deepEqual(run("map(linspace(0, 2, 3), polynomial([1, 0], current))"), [0, 1, 2]);
});

test("finance", () => {
  near("compound(1000, 0.05, 10)", 1628.894626777442);
  near("compound(1000, 0.05, 10, 12)", 1647.0094976902801);
  assert.match(err("compound(1, 0.1, 1, 0)"), /above 0/);
  near("pmt(0.07/12, 60, 20000)", -396.02397, 1e-6);
  near("pmt(0, 10, 1000)", -100);
  near("fv(0.06/12, 120, -100)", 16387.93, 1e-6);
  near("fv(0.1, 3, 0, -1000)", 1331);
  near("fv(0, 4, -100, -50)", 450);
  near("pv(0.08/12, 240, -500)", 59777.145851, 1e-7);
  near("pv(0, 5, -10)", 50);
  near("npv(0.1, -1000, 500, 600)", -1000 / 1.1 + 500 / 1.21 + 600 / 1.331);
  near("npv(0.1, [100, 100])", 100 / 1.1 + 100 / 1.21);
  near("irr([-1000, 300, 400, 500])", 0.0889633, 1e-5);
  near("irr([-100, 110])", 0.1);
  assert.match(err("irr([100, 200])"), /positive and one negative/);
  assert.match(err("pmt(-1, 5, 100)"), /above -1/);
});

test("numeric calculus runs lambdas safely", () => {
  near("derivative(current ^ 2, 3)", 6, 1e-7);
  near("derivative(sin(current), 0)", 1, 1e-7);
  near("derivative(exp(current), 1)", Math.E, 1e-7);
  near("integrate(current ^ 2, 0, 3)", 9, 1e-10);
  near("integrate(sin(current), 0, pi())", 2, 1e-8);
  near("integrate(1 / current, 1, e())", 1, 1e-7);
  assert.equal(run("integrate(current, 2, 2)"), 0);
  assert.match(err("integrate(current, 0, 1, 5000)"), /2 to 2000/);
  near("solve(current ^ 2 - 2, 1)", Math.SQRT2, 1e-10);
  near("solve(cos(current) - current, 1)", 0.7390851332151607, 1e-10);
  assert.match(err("solve(current ^ 2 + 1, 1)"), /didn't settle|flat|infinity/);
  assert.match(err("solve(5, 1)"), /flat/);
  near("bisect(current ^ 3 - 2, 0, 2)", Math.cbrt(2), 1e-10);
  assert.match(err("bisect(current ^ 2 + 1, 0, 2)"), /same sign/);
  assert.match(err("integrate(\"a\", 0, 1)"), /must give a number/);
});

test("the work budget stops runaway nesting", () => {
  const t0 = Date.now();
  const e = err("integrate(integrate(integrate(current, 0, 1, 2000), 0, 1, 2000), 0, 1, 2000)");
  assert.match(e, /too heavy/);
  assert.ok(Date.now() - t0 < 4000);
});

test("page names, variables and tables", () => {
  const props = [
    { id: "a", name: "Price", type: "number" as const, options: [], config: {} },
    { id: "b", name: "Qty", type: "number" as const, options: [], config: {} },
  ];
  const row = { id: "p", title: "", props: { a: 100, b: 3 } };
  const c = compile("Price * Qty + {Qty}", props, { bareNames: true });
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.deps.sort(), ["a", "b"]);
  assert.equal(evaluate(c.ast, { row, props }), 303);
  assert.match(compile("Nope * 2", props, { bareNames: true }).errors[0].message, /nothing called "Nope"/);
  assert.equal(compile("Price", props).errors[0].message, "Column names go in braces: {Price}."); // bare names are opt-in
  assert.equal(compile("Price", props, { bareNames: true, selfId: "a" }).errors[0]?.message, "Price can't read itself.");
  // vars: the graph's x
  const g = compile("x * 2 + Price", props, { bareNames: true, vars: { x: { k: "number" } } });
  assert.equal(evaluate(g.ast, { row, props, vars: { x: 4 } }), 108);
  // tables only on pages
  assert.match(compile('sum(column("T", "A"))', []).errors[0].message, /only works in page calculations/);
  const t = compile('sum(column("T", "A")) / rowCount("T")', [], { page: true });
  assert.deepEqual(t.errors, []);
  const tables = { column: (tb: string, pr: string) => (tb === "T" && pr === "A" ? [1, 2, 3, 6] : fail()), rows: () => 4 };
  assert.equal(evaluate(t.ast, { row, props, tables }), 3);
  assert.match((evaluate(t.ast, { row, props }) as { error: string }).error, /page calculations/);
  tested.push('column("T", "A")', 'rowCount("T")');
});
const fail = (): never => {
  throw new Error("no such table");
};

test("every new function has a test, and none replaced an old one", () => {
  const names = [...Object.keys(buildMath()), ...Object.keys(buildPage())];
  assert.ok(names.length >= 60, `${names.length} functions`);
  assert.deepEqual(names.filter((n) => !tested.some((t) => new RegExp(`\\b${n}\\(`).test(t))), []);
  for (const n of names) assert.ok(FUNCS[n], n);
  assert.equal(new Set(names).size, names.length);
  assert.equal(FUNCS.sum.help.startsWith("sum("), true); // an existing one is untouched
  for (const [n, f] of Object.entries(FUNCS)) assert.ok(f.help.startsWith(n), `${n} help starts with its name`);
});
