/*
 * 7.6 AC-25: every column type says which columns it reads, in one place (readsOf). A column that reads a hidden one is
 * hidden too, so a type that isn't classified would let the value out. Add a new type here and in READS.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PROP_TYPES, REGISTRY } from "./registry";
import { READING_TYPES, readsOf } from "./sources";
import type { PropConfig, PropType } from "./types";

const SAMPLES: Partial<Record<PropType, [PropConfig, string[]]>> = {
  formula: [{ formula: { text: "", ast: { k: "prop", rel: "r", id: "c" }, deps: ["a"], type: "number", volatile: false, error: null } }, ["a", "r", "c"]],
  rollup: [{ rollup: { relationPropId: "r", targetPropId: "c", fn: "sum", filter: { op: "and", children: [{ propId: "f", op: "is", value: 1 }] } as never } }, ["r", "c", "f"]],
  progress: [{ progress: { display: "bar", source: "a" } }, ["a"]],
  sla: [{ sla: { from: "a", targetMinutes: 1, riskPct: 80 } }, ["a"]],
  status_history: [{ statusHistory: { statusPropId: "a" } }, ["a"]],
};

test("every column type in the registry is classified by what it reads", () => {
  assert.deepEqual(Object.keys(REGISTRY).sort(), [...PROP_TYPES].sort());
  for (const type of PROP_TYPES) {
    const [config, reads] = SAMPLES[type] ?? [{}, []];
    assert.deepEqual(readsOf(type, config), reads, type);
    assert.equal(READING_TYPES.includes(type), type in SAMPLES, type);
  }
  assert.deepEqual(readsOf("sla", { sla: { from: "created", targetMinutes: 1, riskPct: 80 } }), []);
  assert.throws(() => readsOf("a_new_type" as PropType, {}), /a_new_type/);
});
