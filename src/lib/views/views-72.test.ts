import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop, Row } from "@/lib/props/types";
import { formatDuration } from "@/lib/number-format";
import { applyView, type ViewCtx } from "./apply";
import { chartApplySpec, resolveChartConfig } from "./charts";
import { defaultSpec, validateViewSpec } from "./spec";

const p = (part: Pick<Prop, "id" | "name" | "type"> & Partial<Prop>): Prop => ({
  options: [],
  config: {},
  description: null,
  ...part,
});

const ctx: ViewCtx = {
  me: "u1",
  myCompany: "co-acme",
  databaseId: "db1",
  timeZone: "Asia/Kolkata",
  weekStart: "monday",
  now: new Date("2026-12-14T10:00:00Z"),
};

test("PBS-7.2.2 duration totals sum in minutes and format as hh:mm", () => {
  const props: Prop[] = [
    p({ id: "title", name: "Task", type: "title" }),
    p({ id: "est", name: "Estimate", type: "duration" }),
  ];
  const rows: Row[] = [
    { id: "r1", title: "A", props: { est: 90 }, computed: {}, meta: { createdAt: "2026-12-14T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 } },
    { id: "r2", title: "B", props: { est: 75 }, computed: {}, meta: { createdAt: "2026-12-14T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 2 } },
  ];
  const spec = validateViewSpec({ ...defaultSpec("table"), calcs: { est: "sum" } }, props);
  const res = applyView(rows, props, spec, ctx);
  assert.equal(res.calcs.est, 165);
  assert.equal(formatDuration(Math.round(Number(res.calcs.est))), "02:45");
});

test("PBS-7.2.3 number view and pie chart validate and aggregate", () => {
  const props: Prop[] = [
    p({ id: "title", name: "Task", type: "title" }),
    p({ id: "status", name: "Status", type: "status", options: [{ id: "done", name: "Done", color: "green", group: "complete" }] }),
    p({ id: "amt", name: "Amount", type: "number" }),
  ];
  const pieSpec = validateViewSpec(
    {
      ...defaultSpec("chart"),
      chart: { kind: "pie", x: { propId: "status" }, y: { fn: "sum", propId: "amt" }, cumulative: false, omitZero: false, height: "m", labels: true, grid: true },
    },
    props,
  );
  assert.equal(pieSpec.chart?.kind, "pie");

  const numSpec = validateViewSpec(
    {
      ...defaultSpec("number"),
      chart: { kind: "number", y: { fn: "average", propId: "amt" }, cumulative: false, omitZero: false, height: "m", labels: true, grid: true },
    },
    props,
  );
  const effective = chartApplySpec({ ...numSpec, chart: { ...resolveChartConfig(numSpec, props), kind: "number", x: undefined } }, props);
  assert.equal(effective.calcs.amt, "average");
});

test("PBS-7.2.4 my_company token matches mapped company and fails closed when unmapped", () => {
  const props: Prop[] = [
    p({ id: "title", name: "Task", type: "title" }),
    p({ id: "client", name: "Client", type: "relation", config: { relation: { databaseId: "db-clients", pairedPropId: null, limit: null } } }),
  ];
  const rows: Row[] = [
    { id: "r1", title: "Acme", props: { client: ["co-acme"] }, computed: {}, meta: { createdAt: "2026-12-14T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 } },
    { id: "r2", title: "Other", props: { client: ["co-other"] }, computed: {}, meta: { createdAt: "2026-12-14T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 2 } },
  ];
  const spec = validateViewSpec({ ...defaultSpec("table"), filter: { op: "and", children: [{ propId: "client", op: "contains", value: { token: "my_company" } }] } }, props);
  assert.equal(applyView(rows, props, spec, ctx).total, 1);
  assert.equal(applyView(rows, props, spec, { ...ctx, myCompany: null }).total, 0);
});

test("PBS-7.2.17 subItems 'top' hides child sub-items from view results", () => {
  const props: Prop[] = [
    p({ id: "title", name: "Task", type: "title" }),
    p({ id: "parent", name: "Parent item", type: "relation", config: { relation: { databaseId: "db1", pairedPropId: null, limit: 1 } } }),
  ];
  const rows: Row[] = [
    { id: "p1", title: "Parent", props: {}, computed: {}, meta: { createdAt: "2026-12-14T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 } },
    { id: "c1", title: "Child", props: { parent: ["p1"] }, computed: {}, meta: { createdAt: "2026-12-14T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 2 } },
  ];
  const nested = validateViewSpec({ ...defaultSpec("table"), subItems: "nested" }, props);
  const top = validateViewSpec({ ...defaultSpec("table"), subItems: "top" }, props);
  assert.equal(applyView(rows, props, nested, ctx).total, 2);
  assert.equal(applyView(rows, props, top, ctx).total, 1);
});
