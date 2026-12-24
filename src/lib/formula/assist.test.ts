import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop } from "../props/types";
import { callAt, compile, examplesFor, functionInsert, FUNCS, paint, splitHelp, suggest } from "./index";

const P = (name: string, type: Prop["type"]): Prop => ({ id: name, name, type, options: [], config: {}, description: null });
const SHOP = [P("Order", "title"), P("Unit price", "number"), P("Qty", "number"), P("Price per piece", "formula"), P("Due", "date"), P("Paid", "checkbox"), P("Notes", "text"), P("Client", "relation"), P("Total", "formula")];
const RELATED = { Client: [P("Name", "title"), P("City", "text"), P("Discount", "number")] };
/** `|` marks the caret. Returns the labels and the text after picking the first item (with `|` at the new caret). */
const at = (marked: string, selfId = "Total") => {
  const caret = marked.indexOf("|"), text = marked.replace("|", "");
  const s = suggest(text, caret, SHOP, RELATED, selfId);
  if (!s) return null;
  const it = s.items[0];
  return { labels: s.items.map((i) => i.label), picked: text.slice(0, s.from) + it.insert.slice(0, it.caret) + "|" + it.insert.slice(it.caret) + text.slice(s.to), items: s.items };
};

test("suggest: columns by the words before the caret", () => {
  assert.deepEqual(at("qty * unit pr|"), { ...at("qty * unit pr|")!, labels: ["Unit price"], picked: "qty * {Unit price}|" });
  assert.equal(at("{Qty} * price|")!.labels[0], "Price per piece"); // starts with the words, before names that contain them
  assert.deepEqual(at("{Qty} * price|")!.labels.slice(0, 2), ["Price per piece", "Unit price"]);
  assert.equal(at("price per p|")!.picked, "{Price per piece}|");
  assert.equal(at("QTY|")!.picked, "{Qty}|");
  assert.equal(at("tot|")!.labels.includes("Total"), false); // never the formula's own column
  assert.equal(at("tot|", "other")!.labels[0], "Total");
  assert.equal(at('"unit pr|'), null); // nothing inside a quoted text
  assert.equal(at('{Notes} & "qty|" & {Order}'), null);
  assert.equal(at("{Qty} * |"), null);
  assert.equal(at("12|"), null);
  assert.equal(at("{Qty} + 2 unit|")!.picked, "{Qty} + 2 {Unit price}|");
  assert.equal(at("p|")!.items[0].type, "formula"); // the column's type comes along
});

test("suggest: inside { and prop(\" only columns, and the closing bracket is not doubled", () => {
  assert.deepEqual(at("{|")!.labels, ["Order", "Unit price", "Qty", "Price per piece", "Due", "Paid", "Notes", "Client"]);
  assert.equal(at("{un|")!.picked, "{Unit price}|");
  assert.equal(at("{un|} * 2")!.picked, "{Unit price}| * 2");
  assert.deepEqual(at("{p|")!.labels, ["Price per piece", "Paid"]); // one letter: only names that start with it
  assert.deepEqual(at("{pr|")!.labels, ["Price per piece", "Unit price"]);
  assert.ok(at("{su|") === null); // no function inside braces
  assert.equal(at('prop("un|')!.picked, 'prop("Unit price")|');
  assert.equal(at('prop("un|")')!.picked, 'prop("Unit price")|');
  assert.ok(at('prop("|')!.items.every((i) => i.kind === "property"));
});

test("suggest: after {Relation}. that relation's columns", () => {
  assert.deepEqual(at("sum({Client}.|)")!.labels, ["Name", "City", "Discount"]);
  assert.equal(at("sum({Client}.{di|})")!.picked, "sum({Client}.{Discount}|)");
  assert.equal(at("sum({Client}.di|)")!.picked, "sum({Client}.{Discount}|)");
  assert.deepEqual(at("{Client}.{|")!.labels, ["Name", "City", "Discount"]);
});

test("suggest: functions in any case, columns first, and by what they do", () => {
  assert.equal(at("rou|")!.picked, "round(|)");
  assert.equal(at("ROU|")!.picked, "round(|)");
  assert.equal(at("tod|")!.picked, "today()|"); // nothing to fill in
  assert.equal(at("rou|({Qty})")!.picked, "round|({Qty})"); // the bracket is already there
  assert.equal(at("round|({Qty})"), null); // already written and opened
  assert.equal(at("ROUND|(2)"), null);
  assert.equal(at("round|")!.labels[0], "round");
  const d = at("d|")!;
  assert.equal(d.labels[0], "Due");
  assert.ok(d.labels.length === 8 && d.labels.includes("date"));
  assert.deepEqual(at("rou|")!.items[0], { kind: "function", label: "round", signature: "round(number, places)", help: FUNCS.round.help.split("): ")[1], insert: "round()", caret: 6 });
  assert.ok(at("remainder|")!.labels.includes("mod")); // found by its help
  assert.equal(at("re|")!.labels.includes("mod"), false);
  assert.ok(at("[1, 2].ma|")!.items.every((i) => i.kind === "function")); // after a dot only functions
  assert.ok(at("le|")!.labels.includes("let") && at("cur|")!.labels.includes("current"));
  assert.equal(at("cur|")!.picked, "current|");
  assert.equal(at("colu|"), null); // page-only functions are not offered
});

test("callAt: the function around the caret and the value the caret is in", () => {
  const c = (marked: string) => callAt(marked.replace("|", ""), marked.indexOf("|"));
  assert.deepEqual(c("round(|"), { name: "round", signature: "round(number, places)", help: FUNCS.round.help.split("): ")[1], arg: 0, params: ["number", "places"] });
  assert.equal(c("round({Qty}, |")!.arg, 1);
  assert.equal(c('IF({Paid}, "a, b", |)')!.name, "if"); // any case; a comma inside text doesn't count
  assert.equal(c('IF({Paid}, "a, b", |)')!.arg, 2);
  assert.equal(c("if(round(1.5, |")!.name, "round");
  assert.equal(c("if(round(1.5, 1), |")!.name, "if");
  assert.equal(c("if(round(1.5, 1), |")!.arg, 1);
  assert.equal(c("if(({Qty} + |")!.name, "if"); // plain brackets are looked through
  assert.equal(c("sum([1, 2, |")!.arg, 0); // commas of a list are not the function's
  assert.equal(c("sum(1, 2, 3, |")!.arg, c("sum(|")!.params.length - 1); // sum(a, b, …) repeats its last value
  assert.equal(c("{Qty}.round(|")!.arg, 1); // the value before the dot is the first
  assert.equal(c('dateBetween({Due}, today(), "da|')!.arg, 2);
  assert.deepEqual(c("dateBetween(|")!.params, ["later", "earlier", "unit"]);
  assert.equal(c("let(x, |")!.name, "let");
  assert.equal(c("{Qty} * |"), null);
  assert.equal(c("round(1)|"), null);
  assert.equal(c("nope(|"), null);
});

test("splitHelp and functionInsert", () => {
  assert.deepEqual(splitHelp("round(number, places): rounds it."), { signature: "round(number, places)", help: "rounds it." });
  assert.deepEqual(splitHelp('date("2026-03-14"): a date from text; date(d) is the day.'), { signature: 'date("2026-03-14")', help: "a date from text; date(d) is the day." });
  assert.deepEqual(splitHelp("current: the item."), { signature: "current", help: "the item." });
  assert.deepEqual(splitHelp("true"), { signature: "true", help: "" });
  for (const [n, f] of Object.entries(FUNCS)) assert.ok(splitHelp(f.help).signature.startsWith(n) && splitHelp(f.help).help, n);
  assert.deepEqual(functionInsert("round"), { insert: "round()", caret: 6 });
  assert.deepEqual(functionInsert("today"), { insert: "today()", caret: 7 });
  assert.deepEqual(functionInsert("let"), { insert: "let()", caret: 4 });
  assert.deepEqual(functionInsert("index"), { insert: "index", caret: 5 });
});

test("examplesFor: written with the table's own columns, and only those that compile", () => {
  const ex = examplesFor(SHOP, RELATED, "Total");
  assert.deepEqual(ex, [
    { key: "math", text: "round({Unit price} * {Qty}, 2)" },
    { key: "daysLeft", text: 'dateBetween({Due}, today(), "days")' },
    { key: "joinText", text: '{Order} & " - " & {Notes}' },
    { key: "ifElse", text: 'if({Paid}, "Yes", "No")' },
    { key: "pulled", text: "sum({Client}.{Discount})" },
  ]);
  for (const e of ex) assert.deepEqual(compile(e.text, SHOP, { selfId: "Total", related: RELATED }).errors, [], e.text);
  assert.deepEqual(examplesFor([P("Name", "title"), P("Amount", "number"), P("Link", "relation")], { Link: [P("Name", "title")] }), [
    { key: "math", text: "{Amount} * 2" },
    { key: "joinText", text: '{Name} & " - " & {Amount}' },
    { key: "ifElse", text: 'if({Amount} > 0, "Yes", "No")' },
    { key: "pulled", text: "count({Link})" },
  ]);
  assert.deepEqual(examplesFor([P("Name", "title")]), []);
  assert.deepEqual(examplesFor([P("Name", "title"), P("A {b}", "number")]).map((e) => e.text), ['prop("A {b}") * 2', '{Name} & " - " & prop("A {b}")', 'if(prop("A {b}") > 0, "Yes", "No")']);
  assert.equal(examplesFor([P("Name", "title"), P("Only", "number")], undefined, "Only").length, 0); // not its own column
});

test("paint: every character, in order, whatever is typed", () => {
  const kinds = (t: string) => paint(t).map((p) => `${p.kind}:${t.slice(p.start, p.end)}`);
  assert.deepEqual(kinds('round({Unit price} * 1.5, 2) & "x"'), ["function:round", "plain:(", "column:{Unit price}", "plain: * ", "number:1.5", "plain:, ", "number:2", "plain:) & ", 'text:"x"']);
  assert.deepEqual(kinds("ROUND (2) + round + nope(1)"), ["function:ROUND", "plain: (", "number:2", "plain:) + round + nope(", "number:1", "plain:)"]);
  assert.deepEqual(kinds("{Unit pr"), ["column:{Unit pr"]);
  assert.deepEqual(kinds('if({Paid}, "Ye'), ["function:if", "plain:(", "column:{Paid}", "plain:, ", 'text:"Ye']);
  assert.deepEqual(kinds(""), []);
  for (const t of ["", "   ", '"\\', "{", "}", "((((", "₹500 × 2 ≠ ;", 'a "b" {c} 1.2.3 e5 .5', "x".repeat(3000)]) {
    const parts = paint(t);
    assert.equal(parts.map((p) => t.slice(p.start, p.end)).join(""), t, t);
    assert.ok(parts.every((p, i) => p.start === (parts[i - 1]?.end ?? 0) && p.end > p.start));
  }
});
