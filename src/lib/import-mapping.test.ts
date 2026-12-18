import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop } from "./props/types";
import { defaultTarget, matchCell, nameIndex, resolveNewColumn } from "./import-mapping";

const props = [
  { id: "t", name: "Name", type: "title" },
  { id: "o", name: "Owner", type: "person" },
  { id: "c", name: "Client", type: "relation" },
  { id: "f", name: "Total", type: "formula" },
] as Pick<Prop, "id" | "name" | "type">[];

test("PBS-7.2.12 a source column maps to the same-named field, any case, Person and Relation included", () => {
  assert.equal(defaultTarget("owner", props), "o");
  assert.equal(defaultTarget(" CLIENT ", props), "c");
  assert.equal(defaultTarget("name", props), "t");
  assert.equal(defaultTarget("Total", props), null); // a formula can't be filled
  assert.equal(defaultTarget("Notes", props), null);
});

test("PBS-7.2.12 a new column never duplicates a name", () => {
  assert.deepEqual(resolveNewColumn("OWNER", props), { existingId: "o" });
  assert.deepEqual(resolveNewColumn("total", props), { name: "total 2" });
  assert.deepEqual(resolveNewColumn("Total", [...props, { id: "x", name: "total 2", type: "text" }]), { name: "Total 3" });
  assert.deepEqual(resolveNewColumn("Notes", props), { name: "Notes" });
});

test("PBS-7.2.12 person cells match by name or email, comma separated, case-insensitive", () => {
  const idx = nameIndex([
    { id: "u1", names: ["Asha Rao", "asha@x.in"] },
    { id: "u2", names: ["Ravi", "RAVI@x.in"] },
  ]);
  assert.deepEqual(matchCell("asha rao, ravi@X.in", idx), { ids: ["u1", "u2"], unmatched: 0 });
  assert.deepEqual(matchCell("Asha@x.in, Asha Rao", idx), { ids: ["u1"], unmatched: 0 });
  assert.deepEqual(matchCell("Nobody, ravi, ", idx), { ids: ["u2"], unmatched: 1 });
  assert.deepEqual(matchCell("", idx), { ids: [], unmatched: 0 });
});

test("PBS-7.2.12 relation cells match row titles; the first of two same titles wins", () => {
  const idx = nameIndex([
    { id: "r1", names: ["Acme"] },
    { id: "r2", names: ["acme"] },
    { id: "r3", names: [""] },
  ]);
  assert.deepEqual(matchCell("ACME", idx), { ids: ["r1"], unmatched: 0 });
  assert.deepEqual(matchCell("Globex", idx), { ids: [], unmatched: 1 });
});

test("PBS-7.2.20 columns auto-map by normalised name: case, punctuation, plural s, up to 2 edits from 5 letters", () => {
  const f = [
    { id: "n", name: "Client Name", type: "text" },
    { id: "e", name: "Email", type: "email" },
    { id: "d", name: "Due date", type: "date" },
    { id: "x", name: "Total", type: "formula" },
  ] as Pick<Prop, "id" | "name" | "type">[];
  assert.equal(defaultTarget("client_names", f), "n");
  assert.equal(defaultTarget("ClientName", f), "n");
  assert.equal(defaultTarget("Emails", f), "e");
  assert.equal(defaultTarget("Due-Date", f), "d");
  assert.equal(defaultTarget("Cliant Nam", f), "n"); // 2 edits
  assert.equal(defaultTarget("Duedat", f), "d");
  assert.equal(defaultTarget("Mail", f), null); // under 5 letters: no fuzzy match
  assert.equal(defaultTarget("Totals", f), null); // formula can't be filled
  assert.equal(defaultTarget("Owner", f), null);
  assert.deepEqual(resolveNewColumn("Emal", f), { name: "Emal" }); // "+ New column" stays new
});
