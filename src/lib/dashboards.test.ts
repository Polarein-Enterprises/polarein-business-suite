import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDashboardWidgets } from "./dashboards";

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
