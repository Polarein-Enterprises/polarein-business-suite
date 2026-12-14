import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzePropImpact, impactSummaryLines } from "./prop-impact";

test("analyzePropImpact finds dependent formulas, rollups, views, linked views, templates, buttons and forms", () => {
  const dbId = "db-1";
  const remoteDb = "db-2";
  const targetId = "col-amt";

  const impact = analyzePropImpact({
    propId: targetId,
    databaseId: dbId,
    props: [
      { id: targetId, name: "Amount", type: "number", databasePageId: dbId },
      { id: "col-tax", name: "Tax", type: "formula", databasePageId: dbId, config: { formula: { text: "", ast: null, deps: [targetId], type: "number", volatile: false, error: null } } },
      { id: "col-btn", name: "Reset", type: "button", databasePageId: dbId, config: { button: { label: "Reset", actions: [{ type: "edit_rows", values: { [targetId]: 0 } }] } } },
    ],
    remoteProps: [
      { id: "rem-rel", name: "Items", type: "relation", databasePageId: remoteDb, config: { relation: { databaseId: dbId, pairedPropId: null, limit: null } } },
      { id: "rem-sum", name: "Total", type: "rollup", databasePageId: remoteDb, config: { rollup: { relationPropId: "rem-rel", targetPropId: targetId, fn: "sum" } } },
      { id: "rem-fm", name: "Linked calc", type: "formula", databasePageId: remoteDb, config: { formula: { text: "", ast: { k: "prop", rel: "rem-rel", id: targetId }, deps: [], type: "number", volatile: false, error: null } } },
    ],
    views: [
      { id: "v1", name: "Sorted", databasePageId: dbId, hostPageId: null, spec: { sorts: [{ propId: targetId, dir: "desc" }] } },
      { id: "v2", name: "Embed", databasePageId: dbId, hostPageId: "p-dash", hostPageTitle: "Exec Dashboard", spec: { calcs: { [targetId]: "sum" } } },
    ],
    templates: [{ id: "t1", name: "Default", defaults: { [targetId]: 100 } }],
    forms: [{ id: "f1", title: "Intake form", fields: [{ propId: targetId }] }],
  });

  assert.equal(impact.formulas.length, 2);
  assert.equal(impact.rollups.length, 1);
  assert.equal(impact.views.length, 1);
  assert.equal(impact.linkedViews.length, 1);
  assert.equal(impact.templates.length, 1);
  assert.equal(impact.buttons.length, 1);
  assert.equal(impact.forms.length, 1);
  assert.equal(impact.total, 8);
  assert.ok(impactSummaryLines(impact).some((l) => l.includes("Exec Dashboard")));
});
