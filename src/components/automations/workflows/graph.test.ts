import assert from "node:assert/strict";
import { test } from "node:test";
import { graphProblems, type DraftGraph } from "@/lib/automations/types";
import { insertStep, joinable, joinStep, layout, removedWith, removeStep, treeOf, type Step } from "./graph";

const step = (id: string, type: Step["type"]): Step => ({ id, type, position: { x: 0, y: 0 }, config: {} });
const start: DraftGraph = { nodes: [step("t", "trigger")], edges: [] };
const shape = (g: DraftGraph) => graphProblems(g).filter((p) => !/Finish setting up/.test(p.message));

test("a step goes into a slot, and what was there follows it", () => {
  let g = insertStep(start, { from: "t" }, step("n", "notify"));
  g = insertStep(g, { from: "t" }, step("c", "condition"));
  assert.deepEqual(g.edges, [{ from: "t", to: "c" }, { from: "c", to: "n", branch: "yes" }]);
  assert.deepEqual(shape(g), []);
});

test("two ways can meet again, never in a circle", () => {
  let g = insertStep(start, { from: "t" }, step("c", "condition"));
  g = insertStep(g, { from: "c", branch: "yes" }, step("a", "notify"));
  assert.deepEqual(joinable(g, { from: "a" }).map((n) => n.id), []);
  assert.deepEqual(joinable(g, { from: "c", branch: "no" }).map((n) => n.id), ["a"]);
  g = joinStep(g, { from: "c", branch: "no" }, "a");
  assert.deepEqual(shape(g), []);
  assert.equal(treeOf(g).root!.lines[0]!.child!.lines[1]!.joins, true);
  assert.equal(layout(g).adds.length, 4);
});

test("removing a step keeps what follows, or takes its two ways with it", () => {
  let g = insertStep(start, { from: "t" }, step("c", "condition"));
  g = insertStep(g, { from: "c", branch: "yes" }, step("a", "notify"));
  g = insertStep(g, { from: "c", branch: "no" }, step("b", "notify"));
  assert.equal(removedWith(g, "a"), 0);
  assert.equal(removedWith(g, "c"), 2);
  assert.deepEqual(removeStep(g, "c"), start);
  const w = insertStep(insertStep(start, { from: "t" }, step("x", "notify")), { from: "x" }, step("y", "notify"));
  assert.deepEqual(removeStep(w, "x").edges, [{ from: "t", to: "y" }]);
});
