import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop, Row } from "@/lib/props/types";
import { parseOverrides } from "./config";
import { knownOverrides, toSheet } from "./sheet";
import { nearestTable } from "./slash";

const prop = (id: string, type: Prop["type"], config: Prop["config"] = {}, options: Prop["options"] = []): Prop => ({ id, name: `ZZ ${id}`, type, config, options, description: null });
const row = (id: string, props: Record<string, unknown>, computed: Record<string, unknown> = {}): Row => ({ id, title: `ZZ row ${id}`, props, computed, meta: { createdAt: "2026-12-01T04:00:00.000Z", createdBy: "u1", editedAt: null, editedBy: null, number: 7 } });
const people = [{ id: "u1", name: "ZZ One" }, { id: "u2", name: "ZZ Two" }];
const status = prop("st", "status", {}, [{ id: "a", name: "Open", color: "gray", group: "todo" }, { id: "b", name: "Shipped", color: "green", group: "complete" }]);
const base = { id: "T", title: "ZZ sheet", people, changes: [], now: "2026-12-26T00:00:00.000Z", timeZone: "Asia/Kolkata", overrides: {}, viewer: { role: "member" as const, personId: "u1" } };

test("every kind of value goes over in the contract's shape", () => {
  const props = [
    prop("name", "title"), status, prop("due", "date"), prop("who", "person"), prop("hours", "duration"), prop("done", "checkbox"),
    prop("up", "relation", { relation: { databaseId: "T", pairedPropId: null, limit: 1, parentItem: true } }),
    prop("block", "relation", { relation: { databaseId: "T", pairedPropId: null, limit: null, blockedBy: true } }),
    prop("client", "relation", { relation: { databaseId: "OTHER", pairedPropId: null, limit: null } }),
    prop("late", "formula", { formula: { text: "", ast: null, deps: [], type: "date", volatile: false, error: null } }),
    prop("sum", "rollup", { rollup: { relationPropId: "client", targetPropId: "x", fn: "sum" } }),
    prop("pay", "currency"), prop("no", "unique_id"),
  ];
  const s = toSheet({ ...base, props, rows: [row("r1", { st: "a", due: "2026-12-30/2027-01-02", who: ["u2"], hours: 90, up: [{ id: "r0", title: "ZZ" }], block: [{ id: "r2", title: "ZZ" }, { id: "r9", title: "Restricted row", restricted: true }], pay: 500 }, { late: { start: "2026-12-31" }, sum: 4 })] });
  assert.deepEqual(s.rows[0], {
    id: "r1",
    parentId: "r0",
    createdAt: "2026-12-01T04:00:00.000Z",
    values: { name: "ZZ row r1", st: "a", due: { start: "2026-12-30", end: "2027-01-02" }, who: ["u2"], hours: 90, done: false, up: ["r0"], block: ["r2"], late: "2026-12-31", sum: 4, no: "7" },
  });
  assert.deepEqual(s.columns.map((c) => c.kind), ["title", "status", "date", "person", "duration", "checkbox", "relation", "relation", "relation", "date", "number", "other", "id"]);
  assert.deepEqual(s.columns.filter((c) => c.kind === "relation").map((c) => c.relation), ["parent", "blocked_by", "other"]);
  assert.deepEqual(s.columns[1].options, [{ id: "a", name: "Open", group: "todo" }, { id: "b", name: "Shipped", group: "complete" }]);
  assert.deepEqual(s.columns[7].options, [{ id: "r2", name: "ZZ" }], "a row the person can't open isn't named");
  assert.deepEqual(s.people, [{ id: "u2", name: "ZZ Two" }], "only people the table names");
  assert.deepEqual(s.trackedColumns, ["st"]);
});

test("a table without a title column still sends row names; moves of a column that isn't there stay out", () => {
  const s = toSheet({ ...base, props: [status], rows: [row("r1", {})], changes: [{ rowId: "r1", columnId: "gone", from: null, to: "a", at: base.now }, { rowId: "r1", columnId: "st", from: "a", to: "b", at: base.now }] });
  assert.equal(s.rows[0].values.title, "ZZ row r1");
  assert.deepEqual(s.changes?.map((c) => c.columnId), ["st"]);
});

test("corrections: unreadable ones count as none, and a deleted or hidden column is left out", () => {
  assert.deepEqual(parseOverrides("not json"), {});
  assert.deepEqual(parseOverrides('{"columns":{"salary":"x"}}'), {});
  const o = parseOverrides('{"columns":{"status":"st","due":"hidden","start":null},"statuses":{"a":"in_review","zz":"done"}}');
  assert.deepEqual(knownOverrides(o, [status]), { columns: { status: "st", start: null }, statuses: { a: "in_review" } });
});

test("the slash item takes the nearest table above the cursor, else the first below, inside columns too", () => {
  const b = (id: string, type = "paragraph", props: Record<string, unknown> = {}, children: never[] = []) => ({ id, type, props, children });
  const doc = [b("p1"), b("cols", "columnList", {}, [b("t1", "inlineTable", { databaseId: "A" })] as never[]), b("p2"), b("t2", "linkedView", { databaseId: "B" }), b("p3"), b("t3", "component", { kind: "table", config: '{"tableId":"C"}' }), b("x", "component", { kind: "chart", config: '{"tableId":"D"}' }), b("p4")];
  assert.deepEqual(["p1", "p2", "p3", "p4"].map((id) => nearestTable(doc, id)?.tableId), ["A", "A", "B", "C"]);
  assert.equal(nearestTable([b("p"), b("t", "inlineTable", { databaseId: "" })], "p"), null, "a table not made yet");
});
