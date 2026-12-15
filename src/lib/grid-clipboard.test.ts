import assert from "node:assert/strict";
import { test } from "node:test";
import { coerce, explainError, matchTitles, parseDateText, parseTSV, planPaste, titleKeys, toTSV } from "./grid-clipboard";
import type { AnyProp } from "./props/registry";

const num: AnyProp = { id: "n", name: "Basic", type: "number", options: [], config: { number: { kind: "currency", currency: "INR" } } };
const sel: AnyProp = { id: "s", name: "PT state", type: "select", options: [{ id: "ka", name: "Karnataka", color: "blue" }], config: {} };
const date: AnyProp = { id: "d", name: "Month", type: "date", options: [], config: {} };
const person: AnyProp = { id: "p", name: "Employee", type: "person", options: [], config: { person: { limit: 1 } } };
const formula: AnyProp = { id: "f", name: "Net pay", type: "formula", options: [], config: {} };
const title: AnyProp = { id: "t", name: "Name", type: "title", options: [], config: {} };

test("TSV: quoted cells with tabs, quotes and line breaks", () => {
  assert.deepEqual(parseTSV('a\t"b\tc"\t"say ""hi"""\n"two\nlines"\tx'), [
    ["a", "b\tc", 'say "hi"'],
    ["two\nlines", "x"],
  ]);
  // A quote mid-cell is just a character (Excel only quotes whole cells).
  assert.deepEqual(parseTSV('5" pipe\t1'), [['5" pipe', "1"]]);
});

test("TSV: Excel line endings (CRLF, CR) and the trailing newline", () => {
  assert.deepEqual(parseTSV("50000\r\n60000\r\n70000\r\n"), [["50000"], ["60000"], ["70000"]]);
  assert.deepEqual(parseTSV("1\t2\r3\t4\r"), [["1", "2"], ["3", "4"]]);
  assert.deepEqual(parseTSV("a\t\tb"), [["a", "", "b"]]);
  assert.deepEqual(parseTSV(""), []);
});

test("TSV round trip", () => {
  const rows = [["plain", "tab\there", 'quo"te'], ["multi\nline", "", "₹50,000"]];
  assert.deepEqual(parseTSV(toTSV(rows)), rows);
});

test("coerce goes through csvIn and clean", () => {
  assert.deepEqual(coerce(num, "₹50,000"), { ok: true, value: 50000 });
  assert.deepEqual(coerce(num, ""), { ok: true, value: null });
  assert.equal(coerce(num, "abc").ok, false);
  assert.deepEqual(coerce(sel, "karnataka"), { ok: true, value: "ka" });
  assert.equal(coerce(sel, "Goa").ok, false);
  assert.deepEqual(coerce(date, "14/12/2026"), { ok: true, value: "2026-12-14" });
  assert.deepEqual(coerce(date, "2026-12-01"), { ok: true, value: "2026-12-01" });
  assert.equal(coerce(date, "31/02/2026").ok, false);
  assert.deepEqual(coerce(person, "Asha Rao", { people: [{ id: "u1", name: "Asha Rao" }] }), { ok: true, value: ["u1"] });
  // clean refuses two people in a one-person column.
  assert.equal(coerce(person, "Asha Rao, Ben", { people: [{ id: "u1", name: "Asha Rao" }, { id: "u2", name: "Ben" }] }).ok, false);
  assert.equal(coerce(formula, "10").ok, false);
});

test("paste coerces each cell and reports the rejected ones", () => {
  const block = parseTSV("50000\r\n60000\r\nn/a\r\n70000\r\n");
  const out = planPaste(block, { row: 0, col: 1 }, ["r1", "r2", "r3"], [title, num, sel]);
  // Three rows only: the fourth pasted line has no row to land on.
  assert.deepEqual(out.cells, [
    { rowId: "r1", propId: "n", value: 50000 },
    { rowId: "r2", propId: "n", value: 60000 },
  ]);
  assert.equal(out.rejected.length, 1);
  assert.equal(out.rejected[0].rowId, "r3");
  assert.match(out.rejected[0].error, /isn't a valid number/);
});

test("paste: titles, extra columns dropped, one cell fills the selection", () => {
  const out = planPaste([["Asha", "Karnataka", "extra"]], { row: 0, col: 0 }, ["r1"], [title, sel]);
  assert.deepEqual(out.titles, [{ rowId: "r1", title: "Asha" }]);
  assert.deepEqual(out.cells, [{ rowId: "r1", propId: "s", value: "ka" }]);
  const fill = planPaste([["Karnataka"]], { row: 0, col: 0 }, ["r1", "r2", "r3"], [sel], {}, { rows: 3, cols: 1 });
  assert.equal(fill.cells.length, 3);
});

test("paste into a relation: titles go to the server as text, not rejected", () => {
  const rel: AnyProp = { id: "rel", name: "Client", type: "relation", options: [], config: { relation: { databaseId: "db2", pairedPropId: null, limit: null } } };
  const out = planPaste([["Asha", " Acme, Globex "]], { row: 0, col: 0 }, ["r1"], [title, rel]);
  assert.deepEqual(out.links, [{ rowId: "r1", propId: "rel", text: "Acme, Globex" }]);
  assert.deepEqual(out.rejected, []);
});

test("matchTitles: trimmed, case-insensitive, comma lists, a title with a comma, and misses", () => {
  const rows = [
    { id: "a", title: "Acme" },
    { id: "g", title: "Globex" },
    { id: "c", title: "Smith, Jones & Co" },
    { id: "a2", title: "acme" },
  ];
  assert.deepEqual(matchTitles("  ACME ", rows), { ids: ["a"] });
  assert.deepEqual(matchTitles("Acme, globex, acme", rows), { ids: ["a", "g"] });
  assert.deepEqual(matchTitles("smith, jones & co", rows), { ids: ["c"] });
  assert.deepEqual(matchTitles("", rows), { ids: [] });
  assert.deepEqual(matchTitles("Acme, Initech", rows), { missing: "Initech" });
  assert.deepEqual(titleKeys("Acme, Globex"), ["acme, globex", "acme", "globex"]);
});

test("explainError turns zod's bare messages into what was wrong", () => {
  assert.equal(explainError("Invalid input: expected number, received string"), "expected a number, got text.");
  assert.equal(explainError("Invalid input: expected string, received undefined"), "a value is missing.");
  assert.equal(explainError("Invalid input"), "that value isn't allowed here.");
  assert.match(explainError("Invalid UUID"), /no longer exists/);
  assert.equal(explainError("That isn't a valid number value."), "That isn't a valid number value.");
});

test("typed dates", () => {
  assert.equal(parseDateText("1-2-2026"), "2026-02-01");
  assert.equal(parseDateText("14 Dec 2026"), "2026-12-14");
  assert.equal(parseDateText("hello"), null);
});
