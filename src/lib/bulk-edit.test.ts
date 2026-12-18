import assert from "node:assert/strict";
import { test } from "node:test";
import { bulkValues, canAdd, moveStep, nextSelection, pushStep, snapshot, type History } from "./bulk-edit";

const rows = [
  { id: "r1", value: ["ana"] },
  { id: "r2", value: null },
  { id: "r3", value: ["bo", "ana"] },
];

test("replace gives every row the same value", () => {
  assert.deepEqual(bulkValues(rows, ["cy"], "replace"), [
    { rowId: "r1", value: ["cy"] },
    { rowId: "r2", value: ["cy"] },
    { rowId: "r3", value: ["cy"] },
  ]);
  assert.deepEqual(bulkValues(rows, null, "replace").map((x) => x.value), [null, null, null]);
});

test("add keeps each row's items and appends only new ones", () => {
  assert.deepEqual(bulkValues(rows, ["ana", "cy"], "add").map((x) => x.value), [["ana", "cy"], ["ana", "cy"], ["bo", "ana", "cy"]]);
  assert.deepEqual(bulkValues(rows, [], "add").map((x) => x.value), [["ana"], null, ["bo", "ana"]], "adding nothing changes nothing");
  assert.deepEqual(bulkValues(rows, null, "add").map((x) => x.value), [["ana"], null, ["bo", "ana"]], "removing the last added chip puts rows back");
});

test("add matches relation links by id", () => {
  const out = bulkValues([{ id: "r1", value: [{ id: "t1", title: "A" }] }], [{ id: "t1", title: "A" }, { id: "t2", title: "B" }], "add");
  assert.deepEqual(out[0].value, [{ id: "t1", title: "A" }, { id: "t2", title: "B" }]);
});

test("add on a non-list value replaces", () => {
  assert.deepEqual(bulkValues(rows, "opt1", "add").map((x) => x.value), ["opt1", "opt1", "opt1"]);
});

test("canAdd: list types only, not when limited to one", () => {
  assert.equal(canAdd("person"), true);
  assert.equal(canAdd("person", true), false);
  assert.equal(canAdd("multi_select"), true);
  assert.equal(canAdd("select"), false);
});

test("row selection: only, toggle, range", () => {
  const order = ["a", "b", "c", "d", "e"];
  assert.deepEqual(nextSelection(order, ["a", "b"], "a", "c", "only"), ["c"]);
  assert.deepEqual(nextSelection(order, ["a"], "a", "c", "toggle"), ["a", "c"]);
  assert.deepEqual(nextSelection(order, ["a", "c"], "a", "c", "toggle"), ["a"]);
  assert.deepEqual(nextSelection(order, ["b"], "b", "d", "range"), ["b", "c", "d"]);
  assert.deepEqual(nextSelection(order, ["e"], "d", "b", "range"), ["e", "b", "c", "d"], "range runs backwards too");
  assert.deepEqual(nextSelection(order, [], null, "c", "range"), ["c"], "no anchor: just the clicked row");
});

test("grid undo: snapshot, push, undo and redo", () => {
  const byId = new Map([["r1", { title: "Asha", props: { n: 5 } as Record<string, unknown> }]]);
  assert.deepEqual(snapshot(byId, [{ rowId: "r1", propId: "n" }, { rowId: "r1", propId: "x" }, { rowId: "gone", propId: "n" }], [{ rowId: "r1" }]), {
    cells: [
      { rowId: "r1", propId: "n", value: 5 },
      { rowId: "r1", propId: "x", value: null },
      { rowId: "gone", propId: "n", value: null },
    ],
    titles: [{ rowId: "r1", title: "Asha" }],
  });
  let h: History<string> = { past: [], future: [] };
  h = pushStep(h, "a");
  h = pushStep(h, "b");
  let m = moveStep(h, "undo");
  assert.equal(m.step, "b");
  m = moveStep(m.h, "undo");
  assert.equal(m.step, "a");
  assert.equal(moveStep(m.h, "undo").step, null);
  m = moveStep(m.h, "redo");
  assert.equal(m.step, "a");
  assert.deepEqual(m.h, { past: ["a"], future: ["b"] });
  // A new edit drops what could be redone; the list keeps the last `cap`.
  assert.deepEqual(pushStep(m.h, "c"), { past: ["a", "c"], future: [] });
  assert.deepEqual(pushStep({ past: ["1", "2"], future: [] }, "3", 2).past, ["2", "3"]);
});

test("grid undo: a trashed-rows step undoes and redoes as one press like a cell edit", () => {
  type S = { cells: string[]; trashed?: string[] };
  let h: History<S> = { past: [], future: [] };
  h = pushStep(h, { cells: ["a"] });
  h = pushStep(h, { cells: [], trashed: ["r1", "r2"] });
  const u = moveStep(h, "undo");
  assert.deepEqual(u.step?.trashed, ["r1", "r2"]);
  assert.deepEqual(moveStep(u.h, "undo").step?.cells, ["a"]);
  assert.deepEqual(moveStep(u.h, "redo").step?.trashed, ["r1", "r2"]);
});
