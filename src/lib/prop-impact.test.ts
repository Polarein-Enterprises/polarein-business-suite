import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzePropImpact, impactSummaryLines, redactImpactInput, renameImpact, renameNoticeLines } from "./prop-impact";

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

test("analyzePropImpact: a column only listed in a view's column order has no view dependents", () => {
  const impact = analyzePropImpact({
    propId: "col-unused",
    databaseId: "db-1",
    props: [
      { id: "col-title", name: "Name", type: "title", databasePageId: "db-1" },
      { id: "col-unused", name: "Notes", type: "text", databasePageId: "db-1" },
    ],
    views: [
      { id: "v1", name: "All", databasePageId: "db-1", hostPageId: null, spec: { props: [{ id: "col-unused", visible: true, width: 200 }] } },
      { id: "v2", name: "Default", databasePageId: "db-1", hostPageId: null, spec: {} },
    ],
    templates: [],
  });
  assert.equal(impact.total, 0);
});

test("analyzePropImpact finds dashboards, page blocks, other tables' buttons and the paired relation; rename lists only name users", () => {
  const db = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const impact = analyzePropImpact({
    propId: "col-rel",
    databaseId: db,
    props: [{ id: "col-rel", name: "Client", type: "relation", databasePageId: db, config: { relation: { databaseId: other, pairedPropId: "rem-rel", limit: null } } }],
    remoteProps: [{ id: "rem-rel", name: "Projects", type: "relation", databasePageId: other, config: { relation: { databaseId: db, pairedPropId: "col-rel", limit: null } } }],
    remoteButtons: [
      { id: "rb", name: "Spawn", type: "button", databasePageId: other, config: { button: { label: "x", actions: [{ type: "add_row", databaseId: db, values: { "col-rel": [] } }] } } },
      { id: "rb2", name: "Own", type: "button", databasePageId: other, config: { button: { label: "x", actions: [{ type: "edit_rows", values: { "col-rel": [] } }] } } },
    ],
    views: [],
    templates: [],
    dashboards: [{ id: "d", title: "Ops", widgets: [{ kind: "chart", config: { tableId: db, groupBy: "col-rel" } }, { kind: "kpi", config: { tableId: other, groupBy: "col-rel" } }] }],
    blocks: [
      { pageTitle: "Home", type: "component", kind: "form", config: JSON.stringify({ tableId: db }) },
      { pageTitle: "Home", type: "button", config: JSON.stringify({ label: "Go", actions: [{ type: "add_row", databaseId: db, values: { "col-rel": [] } }] }) },
    ],
    forms: [
      { id: "f1", title: "Labelled", fields: [{ propId: "col-rel", label: "Customer" }] },
      { id: "f2", title: "Plain", fields: [{ propId: "col-rel" }] },
    ],
  });
  assert.deepEqual(impact.dashboards, ["Ops"]);
  assert.equal(impact.blocks.length, 2);
  assert.deepEqual(impact.buttons, ["Spawn (other table)"]);
  assert.deepEqual(impact.relations, ["Projects (paired relation)"]);
  assert.deepEqual(impact.renames.sort(), ["Form on Home", "Plain"]);
  const r = renameImpact(impact);
  assert.equal(r.total, 2);
  assert.equal(r.formulas.length + r.views.length + r.dashboards.length, 0);
});

test("renameImpact lists formulas as informational: they keep working", () => {
  const impact = analyzePropImpact({
    propId: "col-amt",
    databaseId: "db-1",
    props: [
      { id: "col-amt", name: "Amount", type: "number", databasePageId: "db-1" },
      { id: "col-tax", name: "Tax", type: "formula", databasePageId: "db-1", config: { formula: { text: "", ast: null, deps: ["col-amt"], type: "number", volatile: false, error: null } } },
    ],
    views: [{ id: "v1", name: "Sorted", databasePageId: "db-1", hostPageId: null, spec: { sorts: [{ propId: "col-amt", dir: "desc" }] } }],
    templates: [],
  });
  const r = renameImpact(impact);
  assert.equal(r.total, 1);
  assert.deepEqual(r.views, []);
  assert.deepEqual(renameNoticeLines(r), ["Formulas keep working and show the new name: Tax"]);
});

test("redactImpactInput keeps counts but hides pages, tables and personal views the viewer can't open", () => {
  const DB = "33333333-3333-4333-8333-333333333333";
  const input = redactImpactInput(
    {
      propId: "c",
      databaseId: DB,
      props: [{ id: "c", name: "Amount", type: "number", databasePageId: DB }],
      remoteProps: [{ id: "r", name: "Secret rollup", type: "rollup", databasePageId: "hidden-db" }],
      views: [
        { id: "v1", name: "Ann's view", databasePageId: DB, hostPageId: null, ownerId: "ann", spec: { sorts: [{ propId: "c", dir: "asc" }] } },
        { id: "v2", name: "Mine", databasePageId: DB, hostPageId: null, ownerId: "me", spec: {} },
        { id: "v3", name: "Embed", databasePageId: DB, hostPageId: "hidden-page", hostPageTitle: "Board pay", spec: { calcs: { c: "sum" } } },
      ],
      templates: [],
      dashboards: [{ id: "hidden-dash", title: "Exec", widgets: [{ kind: "kpi", config: { tableId: DB, valueProp: "c", measure: "sum" } }] }],
      blocks: [{ pageId: "hidden-page", pageTitle: "Board pay", type: "component", kind: "kpi", config: JSON.stringify({ tableId: DB, valueProp: "c" }) }],
    },
    "me",
    (id) => id === DB,
  );
  const impact = analyzePropImpact(input);
  const text = JSON.stringify(impact);
  for (const secret of ["Ann's view", "Board pay", "Exec", "Secret rollup"]) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(impact.views, ["Someone's personal view"]);
  assert.deepEqual(impact.linkedViews, ["Embed (on a page you can't open)"]);
  assert.deepEqual(impact.dashboards, ["a page you can't open"]);
  assert.equal(impact.blocks.length, 1);
});
