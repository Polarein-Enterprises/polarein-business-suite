import assert from "node:assert/strict";
import { test } from "node:test";
import { numberFormatOf, rollupFormatFrom } from "../props/registry";
import { calcGroups, calcKey, CALCS } from "./spec";

test("calculations are grouped with totals first and none is lost", () => {
  const g = calcGroups(CALCS.number);
  assert.deepEqual(g.map((x) => x.key), ["numbers", "count", "percent"]);
  assert.deepEqual(g[0].fns.slice(0, 2), ["sum", "average"]);
  for (const list of Object.values(CALCS)) assert.deepEqual(calcGroups(list).flatMap((x) => x.fns).sort(), [...list].sort());
  assert.deepEqual(calcGroups(CALCS.checkbox).map((x) => x.key), ["checks", "count", "percent"]);
});

test("a yes/no formula reads Yes and No; a checkbox stays Checked", () => {
  assert.equal(calcKey("percent_checked", { type: "formula" }), "percent_checked_yn");
  assert.equal(calcKey("checked", { type: "checkbox" }), "checked");
  assert.equal(calcKey("sum", { type: "formula" }), "sum");
});

test("a rollup takes over the column's money format for totals, never for counts", () => {
  const inr = { type: "number" as const, config: { number: { kind: "currency" as const, currency: "INR", display: "bar" as const } } };
  assert.deepEqual(rollupFormatFrom(inr, "sum"), { kind: "currency", currency: "INR" });
  assert.equal(rollupFormatFrom(inr, "count_all"), undefined);
  assert.equal(rollupFormatFrom(inr, "percent_not_empty"), undefined);
  assert.equal(numberFormatOf({ type: "currency", config: { currency: { code: "USD", perCell: false } } })?.currency, "USD");
  assert.equal(rollupFormatFrom({ type: "currency", config: {} }, "average")?.currency, "INR");
});
