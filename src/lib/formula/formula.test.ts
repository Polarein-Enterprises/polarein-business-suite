import assert from "node:assert/strict";
import { test } from "node:test";
import type { FormulaProp } from "./index";
import type { Prop, Row } from "../props/types";
import { buildMath, buildPage } from "./math";
import { compile, evaluate, findCycle, formulaConfig, FUNCS, render, type FValue } from "./index";

const mk = (id: string, name: string, type: Prop["type"], extra: Partial<Prop> = {}): Prop => ({ id, name, type, options: [], config: {}, description: null, ...extra });
const opts = [
  { id: "o1", name: "Karnataka", color: "blue" as const },
  { id: "o2", name: "Maharashtra", color: "green" as const },
];
const PROPS: Prop[] = [
  mk("t", "Name", "title"),
  mk("basic", "Basic", "number"),
  mk("hours", "Hours", "number"),
  mk("txt", "Notes", "text"),
  mk("tags", "Tags", "multi_select", { options: opts }),
  mk("state", "PT state", "select", { options: opts }),
  mk("due", "Due", "date"),
  mk("done", "Done", "checkbox"),
  mk("who", "Assignee", "person"),
  mk("owner", "Owner", "person", { config: { person: { limit: 1 } } }),
  mk("ct", "Created", "created_time"),
  mk("uid", "ID", "unique_id"),
];
const people = new Map([
  ["u1", { name: "Asha Rao", email: "asha@example.com" }],
  ["u2", { name: "Ravi K", email: "ravi@example.com" }],
]);
const NOW = Date.UTC(2026, 11, 14, 6, 30); // 14 Dec 2026 12:00 IST
const mkRow = (props: Record<string, unknown> = {}, computed: Record<string, unknown> = {}): Row => ({
  id: "row1",
  title: "Fix login",
  props,
  computed,
  meta: { createdAt: "2026-12-01T04:30:00.000Z", createdBy: "u1", editedAt: null, editedBy: null, number: 7 },
});

const tested: string[] = [];
function run(text: string, props: Record<string, unknown> = {}, ps: Prop[] = PROPS, computed: Record<string, unknown> = {}): FValue {
  tested.push(text);
  const c = compile(text, ps);
  if (c.errors.length) throw new Error(`${text}: ${c.errors.map((e) => e.message).join("; ")}`);
  const v = evaluate(c.ast, { row: mkRow(props, computed), props: ps, people, now: NOW });
  if (v !== null && typeof v === "object" && "error" in v) throw new Error(`${text}: ${v.error}`);
  return v;
}
const runErr = (text: string, props: Record<string, unknown> = {}) => {
  tested.push(text);
  const c = compile(text, PROPS);
  assert.equal(c.errors.length, 0, c.errors[0]?.message);
  const v = evaluate(c.ast, { row: mkRow(props), props: PROPS, now: NOW });
  assert.ok(v && typeof v === "object" && "error" in v, `${text} should fail at runtime`);
  return (v as { error: string }).error;
};
const errs = (text: string, ps: Prop[] = PROPS, selfId?: string) => compile(text, ps, { selfId }).errors;
const D = (start: string, time = false) => ({ type: "date", start, time });

test("operators and precedence", () => {
  assert.equal(run("1 + 2 * 3"), 7);
  assert.equal(run("(1 + 2) * 3"), 9);
  assert.equal(run("2 ^ 3 ^ 2"), 512); // right-associative
  assert.equal(run("-2 ^ 2"), 4); // unary binds tighter than ^ (plan §3.3)
  assert.equal(run("10 - 4 - 3"), 3);
  assert.equal(run("7 % 4"), 3);
  assert.equal(run("7 / 2"), 3.5);
  assert.equal(run("1 + 2 == 3 and 2 < 3"), true);
  assert.equal(run("true or false and false"), true); // and binds tighter than or
  assert.equal(run("not true == false"), true); // (not true) == false
  assert.equal(run("1 < 2 ? \"a\" : \"b\""), "a");
  assert.equal(run("false ? 1 : true ? 2 : 3"), 2);
  assert.equal(run("1 != 2 and 2 >= 2 and 3 <= 3 and 4 > 3"), true);
  assert.equal(run("1 = 1"), true); // = compares like ==
  assert.equal(run('"a" & "b" + "c"'), "abc");
  assert.equal(run('"Total: " & toText(5)'), "Total: 5");
  assert.equal(run('"Total: " & 5'), "Total: 5"); // & joins
  assert.match(errs('"Total: " + 5')[0].message, /You can't add a number to text with \+/); // no silent conversion
  assert.equal(run("1 && 1 == 1 || false".replace("1 && ", "true && ")), true);
});

test("prop(), {Name} shorthand, empty values and property types", () => {
  assert.equal(run("{Basic} * 2", { basic: 21 }), 42);
  assert.deepEqual(compile("{Basic}", PROPS).ast && compile("{Basic}", PROPS).deps, compile('prop("Basic")', PROPS).deps);
  assert.equal(run('{Basic} == prop("Basic")', { basic: 5 }), true);
  assert.equal(run('prop("Basic") + prop("Hours")'), 0); // empty is 0 in arithmetic
  assert.equal(run('prop("Notes") + "!"'), "!"); // and "" in text
  assert.equal(run('if(prop("Done"), 1, 2)'), 2); // and false in logic
  assert.equal(run('prop("Name")'), "Fix login");
  assert.equal(run('prop("PT state")', { state: "o1" }), "Karnataka");
  assert.deepEqual(run('prop("Tags")', { tags: ["o1", "o2"] }), ["Karnataka", "Maharashtra"]);
  assert.deepEqual(run('prop("Due")', { due: "2026-12-01" }), D("2026-12-01"));
  assert.equal(run('prop("ID")'), 7);
  assert.deepEqual(run('prop("Created")'), D("2026-12-01T10:00:00", true)); // shown in IST
  assert.equal(compile('prop("Hours")', PROPS).type, "number");
  assert.equal(compile('prop("Notes")', PROPS).type, "text");
});

test("logic: if, ifs, empty, equal, unequal, and, or, not", () => {
  assert.equal(run("if(1 > 2, \"y\", \"n\")"), "n");
  assert.equal(run("if(true, 5)"), 5);
  assert.equal(run("ifs(false, 1, true, 2, 3)"), 2);
  assert.equal(run("ifs(false, 1, false, 2, 3)"), 3);
  assert.equal(run("ifs(false, 1)"), null);
  assert.equal(run('empty(prop("Notes"))'), true);
  assert.equal(run("empty(0)"), true);
  assert.equal(run('empty("x")'), false);
  assert.equal(run("equal(1, 1)"), true);
  assert.equal(run("unequal(1, 2)"), true);
  assert.equal(run("and(true, true, false)"), false);
  assert.equal(run("or(false, true)"), true);
  assert.equal(run("not(false)"), true);
});

test("text functions", () => {
  assert.equal(run('length("hello")'), 5);
  assert.equal(run('substring("hello", 1, 3)'), "el");
  assert.equal(run('"hello".substring(2)'), "llo");
  assert.equal(run('contains("hello", "ell")'), true);
  assert.equal(run('test("INV-42", "^INV-\\\\d+$")'), true);
  assert.deepEqual(run('match("a1b22c333", "\\\\d+")'), ["1", "22", "333"]);
  assert.equal(run('replace("a-b-c", "-", "+")'), "a+b-c");
  assert.equal(run('replaceAll("a-b-c", "-", "+")'), "a+b+c");
  assert.equal(run('lower("ABC")'), "abc");
  assert.equal(run('upper("abc")'), "ABC");
  assert.equal(run('repeat("ab", 3)'), "ababab");
  assert.equal(run('padStart("7", 3, "0")'), "007");
  assert.equal(run('padEnd("7", 3, "-")'), "7--");
  assert.equal(run("format(12.5)"), "12.5");
  assert.equal(run("format(true)"), "true");
  assert.equal(run('trim("  hi  ")'), "hi");
  assert.equal(run('join(["a", "b"], ", ")'), "a, b");
  assert.deepEqual(run('split("a,b,c", ",")'), ["a", "b", "c"]);
  assert.equal(run('toNumber("1,234.5")'), 1234.5);
  assert.equal(run("toNumber(true)"), 1);
  assert.match(runErr('toNumber("abc")'), /can't read "abc"/);
  assert.match(runErr('test("aaaa", "(a+)+$")'), /repeats a repeat/);
});

test("style, unstyle and link give rich runs", () => {
  assert.deepEqual(run('style("Hi", "b", "red")'), { type: "rich", runs: [{ text: "Hi", style: ["b", "red"] }] });
  assert.deepEqual(run('style("A", "b") + " plain"'), { type: "rich", runs: [{ text: "A", style: ["b"] }, { text: " plain" }] });
  assert.equal(run('unstyle(style("Hi", "b"))'), "Hi");
  assert.deepEqual(run('unstyle(style("Hi", "b", "i"), "b")'), { type: "rich", runs: [{ text: "Hi", style: ["i"] }] });
  assert.deepEqual(run('link("PBS", "https://example.com")'), { type: "rich", runs: [{ text: "PBS", link: "https://example.com" }] });
  assert.match(runErr('link("x", "javascript:alert(1)")'), /http/);
  assert.match(runErr('style("x", "glow")'), /isn't a style/);
  assert.equal(run('length(style("Hi", "b"))'), 2);
});

test("math functions", () => {
  assert.equal(run("add(2, 3)"), 5);
  assert.equal(run("subtract(5, 3)"), 2);
  assert.equal(run("multiply(4, 3)"), 12);
  assert.equal(run("divide(9, 3)"), 3);
  assert.equal(run("mod(10, 3)"), 1);
  assert.equal(run("pow(2, 10)"), 1024);
  assert.equal(run("min(3, 1, 2)"), 1);
  assert.equal(run("max([3, 9], 2)"), 9);
  assert.equal(run("sum(1, 2, [3, 4])"), 10);
  assert.equal(run("mean(2, 4)"), 3);
  assert.equal(run("median(5, 1, 3, 2)"), 2.5);
  assert.equal(run("abs(-4)"), 4);
  assert.equal(run("round(2.5)"), 3);
  assert.equal(run("round(3.14159, 2)"), 3.14);
  assert.equal(run("ceil(1.1)"), 2);
  assert.equal(run("floor(1.9)"), 1);
  assert.equal(run("sqrt(16)"), 4);
  assert.equal(run("cbrt(27)"), 3);
  assert.equal(run("exp(0)"), 1);
  assert.equal(run("ln(e())"), 1);
  assert.equal(run("log10(1000)"), 3);
  assert.equal(run("log2(8)"), 3);
  assert.equal(run("sign(-3)"), -1);
  assert.equal(run("round(pi(), 2)"), 3.14);
  assert.equal(run('formatNumber(1234567.5, "INR", 0)'), "₹12,34,568");
  assert.equal(run('formatNumber(1234567, "commas")'), "1,234,567");
  assert.equal(run('formatNumber(0.256, "percent", 1)'), "25.6%");
  assert.match(runErr("1 / 0"), /ivided by zero/);
  assert.match(runErr("divide(1, 0)"), /ivided by zero/);
});

test("date functions", () => {
  assert.equal(run('dateBetween(parseDate("2027-01-01"), parseDate("2026-12-01"), "days")'), 31);
  assert.equal(run('dateBetween(parseDate("2027-03-15"), parseDate("2026-12-20"), "months")'), 2);
  assert.equal(run('dateBetween(parseDate("2026-12-01"), parseDate("2027-01-01"), "days")'), -31);
  assert.equal(run('dateBetween(parseDate("2028-01-01"), parseDate("2026-12-01"), "years")'), 1);
  for (let m = 1; m <= 12; m++) assert.equal(run(`month(parseDate("2026-${String(m).padStart(2, "0")}-15"))`), m);
  assert.deepEqual(run("today()"), D("2026-12-14"));
  assert.deepEqual(run("now()"), D("2026-12-14T12:00:00", true));
  assert.equal(compile("now()", PROPS).volatile, true);
  assert.equal(compile("today() == today()", PROPS).volatile, true);
  assert.equal(compile("1", PROPS).volatile, false);
  assert.equal(run('timestamp(parseDate("1970-01-01T05:30"))'), 0); // IST wall time
  assert.deepEqual(run("fromTimestamp(0)"), D("1970-01-01T05:30:00", true));
  assert.equal(run('formatDate(parseDate("2026-12-01"), "D MMM YYYY, dddd")'), "1 Dec 2026, Tuesday");
  assert.equal(run('formatDate(parseDate("2026-12-01T15:05"), "h:mm A")'), "3:05 PM");
  const t = 'parseDate("2026-12-01T15:05")';
  assert.equal(run(`minute(${t})`), 5);
  assert.equal(run(`hour(${t})`), 15);
  assert.equal(run(`weekday(${t})`), 2); // Tuesday, 1 is Monday
  assert.equal(run('weekday(parseDate("2026-12-06"))'), 7); // Sunday
  assert.equal(run('day(date("2026-03-14"))'), 14);
  assert.equal(run('formatDate(date("2026-03-14"), "DD MMM YYYY")'), "14 Mar 2026");
  assert.equal(run(`date(${t})`), 1);
  assert.equal(run(`week(${t})`), 49);
  assert.equal(run('week(parseDate("2027-01-01"))'), 53);
  assert.equal(run(`year(${t})`), 2026);
  assert.deepEqual(run('dateAdd(parseDate("2026-01-31"), 1, "months")'), D("2026-02-28"));
  assert.deepEqual(run('dateAdd(parseDate("2026-12-01"), 2, "weeks")'), D("2026-12-15"));
  assert.deepEqual(run('dateSubtract(parseDate("2026-12-01"), 1, "years")'), D("2025-12-01"));
  assert.deepEqual(run('dateRange(parseDate("2026-12-01"), parseDate("2026-12-05"))'), { type: "date", start: "2026-12-01", end: "2026-12-05", time: false });
  assert.deepEqual(run('dateStart(dateRange(parseDate("2026-12-01"), parseDate("2026-12-05")))'), D("2026-12-01"));
  assert.deepEqual(run('dateEnd(dateRange(parseDate("2026-12-01"), parseDate("2026-12-05")))'), D("2026-12-05"));
  assert.equal(run('month(prop("Due"))'), null); // date functions return empty on an empty date
  assert.equal(run('prop("Due") < parseDate("2027-01-01")', { due: "2026-12-31" }), true);
  assert.equal(run('format(parseDate("2026-12-01"))'), "December 1, 2026");
});

test("list functions, lambdas with current and index", () => {
  assert.equal(run("at([1, 2, 3], 1)"), 2);
  assert.equal(run("at([1, 2, 3], -1)"), 3);
  assert.equal(run("first([4, 5])"), 4);
  assert.equal(run("last([4, 5])"), 5);
  assert.deepEqual(run("slice([1, 2, 3, 4], 1, 3)"), [2, 3]);
  assert.deepEqual(run("concat([1], [2, 3])"), [1, 2, 3]);
  assert.deepEqual(run("sort([3, 1, 2])"), [1, 2, 3]);
  assert.deepEqual(run("sort([3, 1, 2], 0 - current)"), [3, 2, 1]);
  assert.deepEqual(run("reverse([1, 2, 3])"), [3, 2, 1]);
  assert.deepEqual(run("unique([1, 1, 2])"), [1, 2]);
  assert.equal(run("includes([1, 2], 2)"), true);
  assert.equal(run("find([1, 5, 9], current > 3)"), 5);
  assert.equal(run("findIndex([1, 5, 9], current > 3)"), 1);
  assert.deepEqual(run("filter([1, 2, 3, 4], current > 2)"), [3, 4]);
  assert.deepEqual(run("[10, 20, 30].filter(index != 1)"), [10, 30]);
  assert.equal(run("some([1, 2], current == 2)"), true);
  assert.equal(run("every([1, 2], current > 1)"), false);
  assert.deepEqual(run("map([1, 2, 3], current * 2)"), [2, 4, 6]);
  assert.deepEqual(run("[5, 6].map(current + index)"), [5, 7]);
  assert.deepEqual(run("map([[1, 2], [3]], current.map(current * 10))"), [[10, 20], [30]]); // inner current shadows outer
  assert.deepEqual(run("flat([[1], [2, 3]])"), [1, 2, 3]);
  assert.equal(run("length([1, 2, 3])"), 3);
  assert.equal(run('[1, 2].join("-")'), "1-2");
  assert.equal(run("sum([1, 2, 3])"), 6);
  assert.equal(run('prop("Tags").length()', { tags: ["o1", "o2"] }), 2);
  assert.equal(compile("map([1, 2], current * 2)", PROPS).type, "list");
});

test("let and lets scoping", () => {
  assert.equal(run("let(x, 2, x * x)"), 4);
  assert.equal(run("lets(a, 1, b, a + 1, a + b)"), 3);
  assert.equal(run("let(x, 1, let(x, 2, x) + x)"), 3); // inner x shadows, then outer x again
  assert.equal(run("lets(x, 5, map([1, 2], current * x)).sum()"), 15);
  assert.equal(errs("let(x, 1, y)")[0].message, 'There is nothing called "y". Did you mean x?');
  assert.match(errs("let(x, 1, x) + x")[0].message, /nothing called "x"/); // x is out of scope after let
});

test("people and pages: name, email, id", () => {
  assert.deepEqual(run('prop("Assignee").map(current.name())', { who: ["u1", "u2"] }), ["Asha Rao", "Ravi K"]);
  assert.equal(run('prop("Owner").name()', { owner: ["u2"] }), "Ravi K");
  assert.equal(run('email(prop("Owner"))', { owner: ["u1"] }), "asha@example.com");
  assert.equal(run('prop("Owner").id()', { owner: ["u1"] }), "u1");
  assert.equal(run("id()"), "row1");

  const rel = mk("rel", "Lines", "relation", { config: { relation: { databaseId: "db2", pairedPropId: null, limit: null } } });
  const other = [mk("t2", "Name", "title"), mk("amt", "Amount", "number")];
  const ps = [...PROPS, rel];
  const lines: Row[] = [mkRow({ amt: 10 }), { ...mkRow({ amt: 32 }), id: "row2", title: "B" }];
  const text = 'prop("Lines").map(current.prop("Amount")).sum()';
  tested.push(text);
  const c = compile(text, ps, { related: { rel: other } });
  assert.deepEqual(c.errors, []);
  const ctx = { row: mkRow(), props: ps, related: () => lines, relatedProps: () => other };
  assert.equal(evaluate(c.ast, ctx), 42);
  assert.equal(evaluate(compile('prop("Lines").map(current.name()).join(",")', ps, { related: { rel: other } }).ast, ctx), "Fix login,B");
  other[1].name = "Total";
  assert.equal(render(c.ast, ps, { rel: other }), '{Lines}.map(current.prop("Total")).sum()');
});

test("error messages: unknown names, argument counts, type mismatches", () => {
  assert.equal(errs('prop("Basik") * 2')[0].message, "There is no field called {Basik}. Did you mean {Basic}?");
  assert.equal(errs("{basic}").length, 0); // case-insensitive match
  const e = errs('prop("Basik") * 2')[0];
  assert.deepEqual([e.start, e.end], [0, 13]);
  assert.match(errs("rond(2.5)")[0].message, /no function called "rond". Did you mean round\?/);
  assert.equal(
    errs('dateBetween(prop("Due"), prop("Due"))')[0].message,
    'dateBetween needs 3 values: a date, a date and a unit such as "days". You gave 2.',
  );
  assert.match(errs("abs(1, 2)")[0].message, /abs needs 1 value: a number\. You gave 2/);
  assert.match(errs('prop("Notes") * 2')[0].message, /You can.t use \* on text.*use toNumber/);
  assert.match(errs('round(prop("Notes"))')[0].message, /round\(\) needs a number .* but this is text\. Use toNumber\(\)/);
  assert.match(errs('if(prop("Hours"), 1, 2)')[0].message, /needs yes\/no/);
  assert.match(errs('if(true, 1, "a")')[0].message, /same type/);
  assert.match(errs('prop("Hours") < "a"')[0].message, /Can't compare a number with text/);
  assert.equal(errs("1 +")[0].message, "Something is missing after +.");
  assert.match(errs("(1 + 2")[0].message, /Missing \)/);
  assert.match(errs('"abc')[0].message, /closing quote/);
  assert.match(errs("current * 2")[0].message, /only works inside map/);
  assert.match(errs("x".repeat(2001))[0].message, /up to 2000 characters/);
  assert.match(errs("(".repeat(70) + "1" + ")".repeat(70))[0].message, /nested too deeply/);
  assert.equal(compile('prop("Basik")', PROPS).ast, null); // nothing to store while there are errors
});

test("cycles are reported with their path", () => {
  const f = (id: string, name: string, deps: string[]) => mk(id, name, "formula", { config: { formula: { text: "", ast: null, deps, type: "number", volatile: false, error: null } } });
  const ps = [mk("t", "Name", "title"), f("left", "Hours left", []), f("total", "Total hours", ["left"])];
  assert.equal(errs('prop("Total hours") - 1', ps, "left")[0].message, "{Hours left} reads itself through {Total hours}: Hours left > Total hours > Hours left.");
  assert.equal(errs('prop("Hours left") + 1', ps, "left")[0].message, "Hours left can't read itself.");
  assert.deepEqual(findCycle(ps, "left", ["total"]), ["left", "total", "left"]);
  assert.equal(findCycle(ps, "total", ["left"]), null);
});

test("render is rename-safe and round-trips", () => {
  const ps = PROPS.map((p) => ({ ...p }));
  const c = compile('{Basic} * 2 + prop("Hours")', ps);
  ps.find((p) => p.id === "basic")!.name = "Base pay";
  assert.equal(render(c.ast, ps), '{Base pay} * 2 + {Hours}');
  assert.equal(evaluate(compile(render(c.ast, ps), ps).ast, { row: mkRow({ basic: 10, hours: 1 }), props: ps }), 21);
  for (const text of ["(1 + 2) * 3", "1 - (2 - 3)", "-(2 ^ 2)", "(2 ^ 3) ^ 2", "(1 < 2 ? 3 : 4) + 1", "not (true and false)", "(1 + 2).abs()", 'lets(a, 1, b, 2, [a, b].map(current * 2).join(", "))']) {
    const r = render(compile(text, PROPS).ast, PROPS);
    assert.equal(r, text);
  }
});

test("formulaConfig stores what the server needs", () => {
  const cfg = formulaConfig(compile('prop("Hours") * 2', PROPS), { kind: "number", decimals: 1 });
  assert.deepEqual([cfg.deps, cfg.type, cfg.volatile, cfg.error, cfg.format?.decimals], [["hours"], "number", false, null, 1]);
  assert.equal(formulaConfig(compile("rond(1)", PROPS)).error?.startsWith("There is no function"), true);
});

test("reads other formula results from row.computed; errors propagate per cell", () => {
  const ps = [...PROPS, mk("g", "Gross", "formula", { config: { formula: { text: "", ast: null, deps: [], type: "number", volatile: false, error: null } } })];
  assert.equal(run('prop("Gross") * 2', {}, ps, { g: 50 }), 100);
  const c = compile('prop("Gross") * 2', ps);
  assert.deepEqual(evaluate(c.ast, { row: mkRow({}, { g: { error: "x" } }), props: ps }), { error: "Gross has an error." });
});

test("salary formulas (§2.1) give the checked values", () => {
  const money = ["Basic", "HRA", "Special allowance", "Bonus", "Other deductions", "TDS override", "LOP days"];
  const ps: Prop[] = [
    mk("t", "Name", "title"),
    ...money.map((n) => mk(n, n, "number")),
    mk("PT state", "PT state", "select", { options: [...opts, { id: "o3", name: "None", color: "gray" }] }),
    mk("PF on full basic", "PF on full basic", "checkbox"),
    mk("Month", "Month", "date"),
  ];
  const F: [string, string][] = [
    ["Days in month", 'if(empty(prop("Month")), 30, dateBetween(dateAdd(prop("Month"), 1, "months"), prop("Month"), "days"))'],
    ["Gross", 'round((prop("Basic") + prop("HRA") + prop("Special allowance")) * (1 - prop("LOP days") / prop("Days in month")) + prop("Bonus"))'],
    ["PF wage", 'round(prop("Basic") * (1 - prop("LOP days") / prop("Days in month")))'],
    ["PF", 'round(if(prop("PF on full basic"), prop("PF wage"), min(prop("PF wage"), 15000)) * 0.12)'],
    ["Employer PF", 'round(if(prop("PF on full basic"), prop("PF wage"), min(prop("PF wage"), 15000)) * 0.12)'],
    ["ESI", 'if(prop("Gross") <= 21000, ceil(prop("Gross") * 0.0075), 0)'],
    ["Employer ESI", 'if(prop("Gross") <= 21000, ceil(prop("Gross") * 0.0325), 0)'],
    ["PT", 'ifs(prop("PT state") == "Karnataka", if(prop("Gross") >= 25000, 200, 0), prop("PT state") == "Maharashtra", ifs(prop("Gross") <= 7500, 0, prop("Gross") <= 10000, 175, month(prop("Month")) == 2, 300, 200), 0)'],
    ["TDS estimate", 'lets(taxable, prop("Gross") * 12 - 75000, slab, ifs(taxable <= 400000, 0, taxable <= 800000, (taxable - 400000) * 0.05, taxable <= 1200000, 20000 + (taxable - 800000) * 0.10, taxable <= 1600000, 60000 + (taxable - 1200000) * 0.15, taxable <= 2000000, 120000 + (taxable - 1600000) * 0.20, taxable <= 2400000, 200000 + (taxable - 2000000) * 0.25, 300000 + (taxable - 2400000) * 0.30), round(if(taxable <= 1200000, 0, slab) * 1.04 / 12))'],
    ["TDS", 'if(empty(prop("TDS override")), prop("TDS estimate"), prop("TDS override"))'],
    ["Total deductions", 'prop("PF") + prop("ESI") + prop("PT") + prop("TDS") + prop("Other deductions")'],
    ["Net pay", 'prop("Gross") - prop("Total deductions")'],
    ["CTC (month)", 'prop("Gross") + prop("Employer PF") + prop("Employer ESI")'],
  ];
  for (const [name, text] of F) {
    const c = compile(text, ps, { selfId: name });
    assert.deepEqual(c.errors, [], name);
    ps.push(mk(name, name, "formula", { config: { formula: formulaConfig(c) } }));
  }
  const calc = (props: Record<string, unknown>) => {
    const row = mkRow(props);
    for (const [name] of F) row.computed[name] = evaluate(ps.find((p) => p.id === name)!.config.formula!.ast, { row, props: ps });
    return row.computed;
  };
  const A = calc({ Basic: 50000, HRA: 20000, "Special allowance": 10000, "PT state": "o1", Month: "2026-12-01" });
  assert.deepEqual([A.Gross, A.PF, A.ESI, A.PT, A.TDS, A["Net pay"], A["CTC (month)"], A["Days in month"]], [80000, 1800, 0, 200, 0, 78000, 81800, 31]);
  const B = calc({ Basic: 100000, HRA: 40000, "Special allowance": 20000, "PT state": "o1" });
  assert.deepEqual([B.Gross, B.TDS, B["Net pay"]], [160000, 14647, 143353]);
  const C = calc({ Basic: 12000, HRA: 4000, "Special allowance": 2000, "PT state": "o2", Month: "2027-02-01" });
  assert.deepEqual([C.Gross, C.PF, C.ESI, C["Employer ESI"], C.PT, C["Net pay"]], [18000, 1440, 135, 585, 300, 16125]);
  const Dd = calc({ Basic: 30000, "LOP days": 3, Month: "2026-11-01" });
  assert.deepEqual([Dd.Gross, Dd.PF], [27000, 1800]);
});

/** Milliseconds of CPU this test file's own process has used: a busy machine stretches the clock, not this. */
const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
test("one formula over 10,000 rows takes 200 ms or less", () => {
  const ps = [mk("t", "Name", "title"), mk("h", "Hours", "number"), mk("r", "Rate", "number"), mk("s", "PT state", "select", { options: opts })];
  const c = compile('if(prop("PT state") == "Karnataka", round(prop("Hours") * prop("Rate") * 1.18, 2), prop("Hours") * prop("Rate"))', ps);
  const rows = Array.from({ length: 10_000 }, (_, i) => mkRow({ h: i % 40, r: 500 + (i % 7), s: i % 2 ? "o1" : "o2" }));
  const t0 = cpu();
  let total = 0;
  for (const row of rows) total += evaluate(c.ast, { row, props: ps }) as number;
  const took = cpu() - t0;
  assert.ok(total > 0);
  assert.ok(took <= 200, `took ${took.toFixed(1)} ms`);
});

test("TB-7: {Rel}.{Col} pulls one value per linked row; the six spec errors; left/right/toText/average/group", () => {
  const other: FormulaProp[] = [{ id: "bud", name: "Budget", type: "number", options: [] }, { id: "hrs", name: "Hours", type: "number", options: [] }];
  const ps: FormulaProp[] = [
    { id: "rel", name: "Project", type: "relation", options: [] },
    { id: "st", name: "Status", type: "status", options: [{ id: "a", name: "Backlog", color: "gray", group: "todo" }, { id: "b", name: "Doing", color: "blue", group: "in_progress" }, { id: "c", name: "Shipped", color: "green", group: "complete" }] },
    { id: "n", name: "Notes", type: "text", options: [] },
    { id: "bd", name: "Budget", type: "number", options: [] },
  ];
  const c = compile("sum({Project}.{Hours}) + max({Project}.{Budget})", ps, { related: { rel: other } });
  assert.deepEqual(c.errors, []);
  assert.equal(c.type, "number");
  assert.equal(render(c.ast, ps, { rel: other }), "sum({Project}.{Hours}) + max({Project}.{Budget})");
  const rows = [{ id: "r1", title: "A", props: { hrs: 2, bud: 10 } }, { id: "r2", title: "B", props: { hrs: 3, bud: 50 } }];
  const v = evaluate(c.ast, { row: { id: "x", title: "T", props: {} }, props: ps, related: () => rows, relatedProps: () => other });
  assert.equal(v, 55);
  const e = (t: string) => compile(t, ps, { selfId: "zz", related: { rel: other } }).errors;
  assert.equal(e("{Budjet} * 2")[0].message, "There is no field called {Budjet}. Did you mean {Budget}?");
  assert.equal(e("100 - {Notes}")[0].message, "You can't subtract text from a number: {Notes} is text. If it holds a number, use toNumber({Notes}).");
  assert.equal(e('dateAdd(date("2026-01-01"), 1)')[0].message, 'dateAdd needs 3 values: a date, an amount and a unit such as "days". You gave 2.');
  assert.equal(e("if({Budget} > 1, 2")[0].message, "A closing bracket is missing after if( near character 18.");
  assert.equal(run('left("Polarein", 3) & right("Polarein", 2) & toText(1)'), "Polin1");
  assert.equal(run("average(1, 2, 6)"), 3);
  assert.equal(evaluate(compile("group({Status})", ps).ast, { row: { id: "x", title: "", props: { st: "b" } }, props: ps }), "In progress");
  assert.match(e("group({Notes})")[0].message, /status field/);
  tested.push("group({Status})");
});

test("every function in the table has at least one test", () => {
  const covered = new Set([...Object.keys(buildMath()), ...Object.keys(buildPage())]); // tested in math.test.ts
  const missing = Object.keys(FUNCS).filter((n) => !covered.has(n)).filter((name) => !tested.some((t) => new RegExp(`\\b${name}\\(`).test(t)));
  assert.deepEqual(missing, []);
});

test("formulaToLatex: display-only equation from the AST", async () => {
  const { formulaToLatex } = await import("./latex");
  const tex = (t: string) => formulaToLatex(compile(t, []).ast!);
  assert.equal(tex("1 + 2 * 3"), "1 + 2 \\cdot 3");
  assert.equal(tex("(1 + 2) * 3"), "\\left(1 + 2\\right) \\cdot 3");
  assert.equal(tex("sqrt(2) / 4"), "\\frac{\\sqrt{2}}{4}");
  assert.equal(tex("2 ^ 3"), "2^{3}");
});

test("17 Dec review: column references, date arithmetic and nested calls", () => {
  const D0 = { due: D("2026-12-20") };
  assert.equal(run("{Basic} * 2", { basic: 21 }), 42);
  assert.equal(run('prop("Basic") * 2', { basic: 21 }), 42);
  assert.deepEqual(run('dateAdd({Due}, 3, "days")', D0), D("2026-12-23"));
  assert.deepEqual(run('dateSubtract({Due}, 1, "weeks")', D0), D("2026-12-13"));
  // add() takes numbers and text, not dates: the error says what to use instead
  assert.match(errs("add({Due}, 3)")[0]?.message ?? "", /dateAdd/);
  // nested calls
  assert.equal(run('if(dateBetween(now(), {Due}, "days") > 3, "late", "ok")', D0), "ok");
  assert.equal(run('if(dateBetween(now(), {Due}, "days") > 3, "late", "ok")', { due: D("2026-12-01") }), "late");
  assert.equal(run('if(not empty({Due}), if(dateBetween({Due}, now(), "days") > 3, "far", "soon"), "none")', D0), "far");
  assert.equal(run('round(max({Basic}, abs(-3)) * 1.5)', { basic: 2 }), 5);
});

/* ---------- the editor rework: any case, spreadsheet symbols, plain messages with a fix ---------- */

const P2 = (name: string, type: Prop["type"]): Prop => mk(name, name, type);
const STATES = ["To do", "In progress", "Shipped", "Notes"].map((name, i) => ({ id: `s${i}`, name, color: "gray" as const }));
const SHOP: Prop[] = [P2("Order", "title"), P2("Unit price", "number"), P2("Qty", "number"), P2("Due", "date"), P2("Start", "date"), P2("Paid", "checkbox"), mk("Status", "Status", "status", { options: STATES }), P2("Notes", "text"), P2("Client", "relation")];
const CLIENTS: Prop[] = [P2("Name", "title"), P2("Discount", "number")];
const shopRow = { id: "r", title: "Chair", props: { "Unit price": 4500, Qty: 12, Due: "2026-12-30", Start: "2026-12-20", Notes: "hi", Paid: true } };
const shop = (text: string) => compile(text, SHOP, { selfId: "zz", related: { Client: CLIENTS } });
const value = (text: string) => {
  const c = shop(text);
  assert.deepEqual(c.errors, [], text);
  return evaluate(c.ast, { row: shopRow, props: SHOP, people, now: NOW });
};
/** The first error's message, and the text after its fix is applied. */
const issue = (text: string): [string, string | null] => {
  const e = shop(text).errors[0];
  assert.ok(e, `${text} should have an error`);
  return [e.message, e.fix ? text.slice(0, e.fix.start) + e.fix.text + text.slice(e.fix.end) : null];
};

test("function names and keywords work in any case and are stored in the table's spelling", () => {
  const spans = (t: string) => JSON.stringify(compile(t, PROPS).ast);
  assert.equal(spans("SUM(1, 2)"), spans("sum(1, 2)"));
  assert.equal(spans('DateBetween(TODAY(), Now(), "days")'), spans('dateBetween(today(), now(), "days")'));
  assert.equal(spans("TRUE AND NOT FALSE Or false"), spans("true and not false or false"));
  assert.equal(spans("LET(x, 2, x * x)"), spans("let(x, 2, x * x)"));
  assert.equal(spans('PROP("Basic") + [1, 2].SUM()'), spans('prop("Basic") + [1, 2].sum()'));
  assert.equal(render(compile('IF(TRUE, Round(2.5), ABS(-1))', PROPS).ast, PROPS), "if(true, round(2.5), abs(-1))");
  assert.equal(run("Round(2.567, 2) + ABS(-1)"), 3.57);
  assert.match(errs("let(x, 1, X)")[0].message, /nothing called "X"/); // let-names stay exact
  assert.match(errs("map([1], Current)")[0].message, /nothing called "Current"/); // and so do current and index
  const lower = Object.keys(FUNCS).map((n) => n.toLowerCase());
  assert.equal(new Set(lower).size, lower.length); // no two functions differ only by case
});

test("spreadsheet symbols and a leading = are accepted", () => {
  assert.equal(value("{Unit price} × {Qty}"), 54000);
  assert.equal(value("{Unit price} ÷ {Qty}"), 375);
  assert.equal(value("{Qty} − 1"), 11);
  assert.equal(value("{Qty} ≤ 12 and {Qty} ≥ 12 and {Qty} ≠ 5 and {Qty} <> 5"), true);
  assert.equal(value("=SUM({Unit price}, {Qty})"), 4512);
  assert.equal(value("= ({Unit price}*{Qty})"), 54000);
  assert.equal(render(shop("={Qty} ≠ 5").ast, SHOP), "{Qty} != 5");
  const at = shop("{Qty} × {Nope}").errors[0]; // spans still point at the typed text
  assert.deepEqual([at.start, at.end], [8, 14]);
  assert.equal(shop("=").errors[0].message, "Something is missing after =.");
});

test("existing formulas keep their text and value", () => {
  const same: [string, unknown][] = [
    ["{Unit price} * {Qty}", 54000],
    ['dateBetween({Due}, {Start}, "days")', 10],
    ['{Order} & " for " & toText({Qty}) & " pieces"', "Chair for 12 pieces"],
    ['if({Paid}, "Paid", "Due")', "Paid"],
    ["round({Unit price} * 0.18, 2)", 810],
    ["{Qty} % 5 + 7 % -4", 5],
    ["{Qty} > 5 and not {Paid} or true", true],
    ["lets(a, {Qty}, b, a + 1, a * b)", 156],
    ["[1, 2, 3].map(current * 2).sum()", 12],
    ["{Qty} == 12 ? 1 : 2", 1],
  ];
  for (const [text, want] of same) {
    assert.equal(value(text), want, text);
    assert.equal(render(shop(text).ast, SHOP), text);
  }
});

test("column names without braces: one fix braces them all", () => {
  assert.deepEqual(issue("qty * unit price"), ["Column names go in braces: {Qty}, {Unit price}.", "{Qty} * {Unit price}"]);
  assert.equal(shop("qty * unit price").errors.length, 1); // it replaces the parser's complaint
  assert.deepEqual(issue("Qty * 2"), ["Column names go in braces: {Qty}.", "{Qty} * 2"]);
  assert.deepEqual(issue('if(paid, "Yes", notes)'), ["Column names go in braces: {Paid}, {Notes}.", 'if({Paid}, "Yes", {Notes})']);
  assert.deepEqual(issue('round(UNIT PRICE * qty, 2) & " qty"'), ["Column names go in braces: {Unit price}, {Qty}.", 'round({Unit price} * {Qty}, 2) & " qty"']);
  assert.equal(value("{Qty} * {Unit price}"), 54000);
  assert.deepEqual(shop('"qty" & {Notes}').errors, []); // inside quotes it is text
  assert.deepEqual(shop("let(qty, 2, qty * {Qty})").errors, []); // a let-name is not a column
  assert.match(issue("let(qty, 2, qty * Nope)")[0], /nothing called "Nope"/);
  // other errors are kept beside it
  assert.deepEqual(shop("Qty * Nope").errors.map((e) => e.message), ["Column names go in braces: {Qty}.", 'There is nothing called "Nope". If it is text, put it in double quotes: "Nope".']);
  // page calculations read bare names already
  assert.deepEqual(compile("Qty * 2", SHOP, { bareNames: true }).errors, []);
});

test("plain messages, each with the fix that cures it", () => {
  const cases: [string, string, string | null, unknown?][] = [
    ['if({Paid}, Yes, "No")', 'There is nothing called "Yes". If it is text, put it in double quotes: "Yes".', 'if({Paid}, "Yes", "No")', "Yes"],
    ['if({Status} = Posted, "a", "b")', 'There is nothing called "Posted". If it is text, put it in double quotes: "Posted".', 'if({Status} = "Posted", "a", "b")', "b"],
    ["Notez & {Order}", "There is no field called Notez. Did you mean {Notes}?", "{Notes} & {Order}", "hiChair"],
    ["{Notez} & {Order}", "There is no field called {Notez}. Did you mean {Notes}?", "{Notes} & {Order}", "hiChair"],
    ["sum({Client}.{Discnt})", "There is no field called {Discnt}. Did you mean {Discount}?", "sum({Client}.{Discount})", 0],
    ["rond({Qty} / 5)", 'There is no function called "rond". Did you mean round?', "round({Qty} / 5)", 2],
    ["today", "today is a function: write today(…).", "today()"],
    ["{Unit price} {Qty}", "An operator such as + - * / or & is missing between {Unit price} and {Qty}.", null],
    ["round({Qty}) 2", "An operator such as + - * / or & is missing before 2.", null],
    ['if({Paid} "Yes", "No")', 'A comma or an operator such as + - * / or & is missing between {Paid} and "Yes".', null],
    ["{Unit price} x {Qty}", "Use * to multiply.", "{Unit price} * {Qty}", 54000],
    ["{Unit price} *", "Something is missing after *.", null],
    ["* {Qty}", "Something is missing before *.", null],
    ['if({Paid}; "Yes"; "No")', "Use a comma between values, not a semicolon.", 'if({Paid}, "Yes", "No")', "Yes"],
    ["round({Unit price}", "A closing bracket is missing after round( near character 18.", "round({Unit price})", 4500],
    ["({Unit price} * {Qty}", "Missing ) to close the ( here.", "({Unit price} * {Qty})", 54000],
    ["{Qty} * 2)", "This ) has no matching (.", "{Qty} * 2", 24],
    ["{Unit price * 2", "This { is missing its closing }.", "{Unit price} * 2", 9000],
    ["{Unit price} * 18%", "% gives the remainder of a division. For 18 percent write 0.18.", "{Unit price} * 0.18", 810],
    ["7.5% * {Qty}", "% gives the remainder of a division. For 7.5 percent write 0.075.", "0.075 * {Qty}"],
    ["1,000 + {Qty}", "Write numbers without a comma: 1000.", "1000 + {Qty}", 1012],
    ["{Due} - {Start}", 'To count the days between two dates, use dateBetween: dateBetween({Due}, {Start}, "days").', 'dateBetween({Due}, {Start}, "days")', 10],
    ["{Due} + 7", 'To move a date by some days, use dateAdd: dateAdd({Due}, 7, "days").', 'dateAdd({Due}, 7, "days")'],
    ["7 + {Due}", 'To move a date by some days, use dateAdd: dateAdd({Due}, 7, "days").', 'dateAdd({Due}, 7, "days")'],
    ["{Due} - 3", 'To move a date by some days, use dateSubtract: dateSubtract({Due}, 3, "days").', 'dateSubtract({Due}, 3, "days")'],
    ["{Order} + {Qty}", "You can't add a number to text with +: {Qty} is a number. Use & to join them: {Order} & {Qty}.", "{Order} & {Qty}", "Chair12"],
    ['{Due} < "2027-01-01"', 'Write the date as date("2027-01-01").', '{Due} < date("2027-01-01")', true],
    ["{Paid} = yes", "{Paid} is already yes or no, so write {Paid}.", "{Paid}", true],
    ["{Paid} = No", "{Paid} is already yes or no, so write not {Paid}.", "not {Paid}", false],
    ["{Paid} != yes", "{Paid} is already yes or no, so write not {Paid}.", "not {Paid}", false],
    ["{Due} * 2", "You can't use * on a date: {Due} is a date.", null],
    ["{Client} + 1", "You can't use + on a list: {Client} is a list.", null],
    ["{Qty} and {Paid}", "and needs yes/no values, but this is a number.", null],
    ['if({Qty} > 5, "Many", 0)', "Both results of if() should be the same type, but one is text and the other is a number.", null],
    ["{Qty} < {Notes}", "Can't compare a number with text. Use toNumber() to turn text into a number.", null],
  ];
  for (const [text, message, fix, want] of cases) {
    assert.deepEqual(issue(text), [message, fix], text);
    if (fix) assert.deepEqual(shop(fix).errors, [], fix);
    if (want !== undefined) assert.equal(value(fix!), want, fix!);
  }
  assert.deepEqual(value('dateAdd({Due}, 7, "days")'), D("2027-01-06"));
  // no jargon in any message
  for (const [text] of cases) for (const e of shop(text).errors) assert.doesNotMatch(e.message, /expression|boolean|end of the formula|true\/false| is (number|date)\b|list of/, text);
  // a fix that would not get the formula further is not offered
  assert.equal(shop("{Qty} + (").errors[0].fix, undefined);
  assert.equal(shop("round({Unit price} *").errors[0].fix, undefined);
  // the two errors of one formula are fixed one after the other
  const two = shop("if({Paid}, Yes, No)").errors;
  assert.deepEqual(two.map((e) => e.fix?.text), ['"Yes"', '"No"']);
  // a formula that compiled before still does: text compared with a checkbox is not an error
  assert.deepEqual(shop('{Paid} = "yes"').errors, []);
});

test("option names without quotes and amounts with a currency sign", () => {
  assert.deepEqual(issue("{Status} = In progress"), ['Text goes in double quotes: "In progress".', '{Status} = "In progress"']);
  assert.deepEqual(issue("{Status} = shipped"), ['Text goes in double quotes: "Shipped".', '{Status} = "Shipped"']); // the option's own spelling
  assert.deepEqual(issue("status = in progress"), ['Column names go in braces: {Status}. Text goes in double quotes: "In progress".', '{Status} = "In progress"']);
  assert.deepEqual(issue('if(status = to do, notes, "x")'), ['Column names go in braces: {Status}, {Notes}. Text goes in double quotes: "To do".', 'if({Status} = "To do", {Notes}, "x")']); // a column wins over an option of the same name
  assert.equal(shop("{Status} = In progress").errors.length, 1);
  assert.deepEqual(shop('{Status} = "in progress"').errors, []);
  assert.equal(value('{Status} = "In progress"'), false);
  assert.deepEqual(issue("₹500 + 2"), ["Write amounts as plain numbers: 500.", "500 + 2"]);
  assert.deepEqual(issue("{Qty} * $1,500.50"), ["Write amounts as plain numbers: 1500.50.", "{Qty} * 1500.50"]);
  assert.deepEqual(issue("Rs 500 + Rs. 20 + ₹ 3"), ["Write amounts as plain numbers: 500.", "500 + 20 + 3"]);
  assert.equal(value("500 + 20 + 3"), 523);
  assert.deepEqual(shop('"₹500" & {Notes}').errors, []); // inside quotes it is text
});
