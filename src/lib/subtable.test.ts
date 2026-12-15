import assert from "node:assert/strict";
import { test } from "node:test";
import { REGISTRY, statusDefaults } from "./props/registry";
import { resolveSubtable, subtableCount, subtableStats, templateOf } from "./subtable";

test("stats count items and progress from a checkbox, else a status", () => {
  const box = [{ id: "n", type: "title" as const, options: [] }, { id: "d", type: "checkbox" as const, options: [] }];
  assert.deepEqual(subtableStats(box, [{ props: { d: true } }, { props: {} }, { props: { d: true } }]), { n: 3, done: 2, total: 3 });
  const st = [{ id: "s", type: "status" as const, options: statusDefaults() }];
  assert.deepEqual(subtableStats(st, [{ props: { s: "done" } }, { props: { s: "in-progress" } }, { props: null }]), { n: 3, done: 1, total: 3 });
  assert.deepEqual(subtableStats([{ id: "t", type: "text" as const, options: [] }], [{ props: {} }]), { n: 1, done: 0, total: 0 });
  assert.deepEqual(subtableStats(box, []), { n: 0, done: 0, total: 0 });
});

test("a row's table: its pointer, else its only free inline database", () => {
  assert.equal(resolveSubtable("a", ["a"], ["a", "b"]), "a");
  assert.equal(resolveSubtable(undefined, [], ["a"]), "a");
  assert.equal(resolveSubtable(undefined, [], ["a", "b"]), null);
  assert.equal(resolveSubtable(undefined, [], []), null);
  assert.equal(resolveSubtable(undefined, ["a"], ["a"]), null, "taken by another column");
  assert.equal(resolveSubtable(undefined, ["a"], ["a", "b"]), "b");
  assert.equal(resolveSubtable("gone", ["gone"], ["b"]), "b", "a pointer to a deleted table falls back");
});

test("the cell value is the count for sort, filter, calculations, formulas and CSV", () => {
  const p = { id: "x", name: "Checklist", type: "subtable" as const, options: [] };
  const row = (n?: number) => ({ id: "r", title: "", props: {}, computed: n === undefined ? {} : { x: { n, done: 1, total: n, db: "d" } } });
  const d = REGISTRY.subtable;
  assert.equal(d.read(row(3), p), 3);
  assert.equal(d.read(row(), p), null);
  assert.equal(d.compare(p, 2, 10) < 0, true);
  assert.equal(d.csvOut(p, 3), "3");
  assert.equal(d.csvOut(p, null), "");
  assert.equal(d.toFormula(p, 3), 3);
  assert.equal(subtableCount({ n: 0 }), 0);
  assert.equal(subtableCount(null), null);
  assert.throws(() => d.clean(p, "x"));
  assert.equal(templateOf({}), "checklist");
  assert.equal(templateOf({ config: { subtable: { template: "tasks" } } }), "tasks");
  assert.equal(templateOf({ config: { subtable: { template: "zzz" } } }), "checklist");
});
