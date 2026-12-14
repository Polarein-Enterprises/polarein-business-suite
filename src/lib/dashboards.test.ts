import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS } from "./components";
import { compactWidget, maskDeniedWidgets, parseDashboardWidgets } from "./dashboards";

test("PBS-7.2.14 parseDashboardWidgets validates linked view, chart and kpi widgets and drops invalid items", () => {
  const dbId = "123e4567-e89b-12d3-a456-426614174000";
  const viewId = "223e4567-e89b-12d3-a456-426614174000";
  const widgets = parseDashboardWidgets({
    widgets: [
      { id: "w1", kind: "view", span: 2, viewId, databaseId: dbId, title: "Active tasks" },
      { id: "w2", kind: "chart", span: 1, config: { tableId: dbId, chart: "bar", measure: "sum" } },
      { id: "w3", kind: "kpi", span: 1, config: { tableId: dbId, measure: "count" } },
      { id: "bad", kind: "unknown" },
    ],
  });
  assert.equal(widgets.length, 3);
  assert.equal(widgets[0].span, 2);
  assert.equal(widgets[0].viewId, viewId);
  assert.equal(widgets[1].config?.tableId, dbId);
  assert.equal(widgets[2].kind, "kpi");
});

test("compactWidget stores only non-default config and drops unknown keys", () => {
  const dbId = "123e4567-e89b-12d3-a456-426614174000";
  const w = compactWidget({ id: "w1", kind: "chart", span: 1, denied: true, config: { ...DEFAULTS, tableId: dbId, chart: "pie" } });
  assert.deepEqual(w, { id: "w1", kind: "chart", span: 1, config: { tableId: dbId, chart: "pie" } });
  assert.deepEqual(compactWidget({ id: "w2", kind: "kpi", config: DEFAULTS }), { id: "w2", kind: "kpi", span: 1 });
});

test("maskDeniedWidgets hides the title and config of widgets on tables the viewer can't open", () => {
  const open = "123e4567-e89b-12d3-a456-426614174000";
  const shut = "323e4567-e89b-12d3-a456-426614174000";
  const out = maskDeniedWidgets(
    [
      { id: "a", kind: "view", span: 2, viewId: "223e4567-e89b-12d3-a456-426614174000", databaseId: shut, title: "Salaries" },
      { id: "b", kind: "chart", span: 1, config: { ...DEFAULTS, tableId: shut, title: "Pay by team" } },
      { id: "c", kind: "kpi", span: 1, config: { ...DEFAULTS, tableId: open } },
    ],
    (id) => id === open,
  );
  assert.deepEqual(out[0], { id: "a", kind: "view", span: 2, denied: true });
  assert.deepEqual(out[1], { id: "b", kind: "chart", span: 1, denied: true });
  assert.equal(out[2].denied, undefined);
});
