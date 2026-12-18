import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop, Row } from "@/lib/props/types";
import { applyView, EMPTY, type ViewCtx } from "./apply";
import { boardMove } from "./board";
import { defaultSpec } from "./spec";

const opts = [
  { id: "draft", name: "Draft", color: "gray" as const, group: "todo" as const },
  { id: "approved", name: "Approved", color: "blue" as const, group: "in_progress" as const },
  { id: "paid", name: "Paid", color: "green" as const, group: "complete" as const },
];
const prop = (id: string, type: Prop["type"], extra: Partial<Prop> = {}): Prop => ({ id, name: id, type, options: [], config: {}, description: null, ...extra });
const status = prop("status", "status", { options: opts });
const ctx: ViewCtx = { me: "u1", timeZone: "Asia/Kolkata", weekStart: "monday", now: new Date("2026-12-14T06:00:00Z") };
const row = (id: string, p: Record<string, unknown>): Row => ({ id, title: id, props: p, computed: {}, meta: { createdAt: "2026-12-01T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: null } });

test("dragging a card from Draft to Approved writes the status and regroups the row", () => {
  const props = [prop("title", "title"), status];
  const rows = [row("a", { status: "draft" }), row("b", { status: "draft" })];
  const spec = { ...defaultSpec("board"), group: { propId: "status", hideEmpty: false, order: "manual" as const, collapsed: [] } };
  const move = boardMove(status, rows[0].props.status, "draft", "approved");
  assert.deepEqual(move, { value: "approved" });
  rows[0].props.status = move!.value;
  const groups = applyView(rows, props, spec, ctx).groups;
  assert.deepEqual(groups.map((g) => [g.key, g.rows.map((r) => r.id)]), [["draft", ["b"]], ["approved", ["a"]], ["paid", []]]);
});

test("select and status: to the empty group clears; unknown options and same group don't write", () => {
  assert.deepEqual(boardMove(status, "draft", "draft", EMPTY), { value: null });
  assert.deepEqual(boardMove(status, null, EMPTY, "paid"), { value: "paid" });
  assert.equal(boardMove(status, "draft", "draft", "draft"), null);
  assert.equal(boardMove(status, "draft", "draft", "gone"), null);
});

test("multi-select and person swap the source value for the target and keep the rest", () => {
  const tags = prop("tags", "multi_select", { options: opts });
  assert.deepEqual(boardMove(tags, ["draft", "paid"], "draft", "approved"), { value: ["paid", "approved"] });
  assert.deepEqual(boardMove(tags, null, EMPTY, "paid"), { value: ["paid"] });
  const people = prop("owner", "person");
  assert.deepEqual(boardMove(people, ["u1", "u2"], "u1", "u3"), { value: ["u2", "u3"] });
  assert.deepEqual(boardMove({ ...people, config: { person: { limit: 1 } } }, ["u1"], "u1", "u3"), { value: ["u3"] });
  assert.deepEqual(boardMove(people, ["u1"], "u1", EMPTY), { value: null });
});

test("checkbox writes true or false; read-only groupings refuse", () => {
  const done = prop("done", "checkbox");
  assert.deepEqual(boardMove(done, false, "false", "true"), { value: true });
  assert.deepEqual(boardMove(done, true, "true", "false"), { value: false });
  assert.equal(boardMove(prop("due", "date"), "2026-12-01", "2026-12", "2027-01"), null);
  assert.equal(boardMove(prop("net", "formula"), 1, "1", "2"), null);
});

test("board columns follow the option order: status by group, then position; never by name or first row", () => {
  // A To-do option added last still lands before In progress, as the property editor lists it.
  const st = prop("st", "status", { options: [...opts, { id: "backlog", name: "Backlog", color: "gray", group: "todo" }] });
  const sel = prop("sel", "select", { options: [{ id: "z", name: "Zebra", color: "gray" }, { id: "a", name: "Apple", color: "blue" }] });
  const rows: Row[] = [{ id: "r1", title: "", props: { st: "paid", sel: "a" }, computed: {}, meta: { createdAt: "", createdBy: "", editedAt: null, editedBy: null, number: null } }];
  const keys = (propId: string) => applyView(rows, [st, sel], { ...defaultSpec("board"), group: { propId, hideEmpty: false, order: "asc", collapsed: [] } }, ctx).groups.map((g) => g.key);
  assert.deepEqual(keys("st"), ["draft", "backlog", "approved", "paid"]);
  assert.deepEqual(keys("sel"), ["z", "a"]);
});

test("a card moved to the first (New) column lands there; a row with no status stays in No Status", () => {
  const st = prop("st", "status", { options: [{ id: "not-started", name: "New", color: "gray", group: "todo" }, ...opts] });
  const meta = { createdAt: "", createdBy: "", editedAt: null, editedBy: null, number: null };
  const at = (value: unknown): Row[] => [{ id: "r1", title: "", props: value === undefined ? {} : { st: value }, computed: {}, meta }];
  const counts = (rows: Row[]) => Object.fromEntries(applyView(rows, [st], { ...defaultSpec("board"), group: { propId: "st", hideEmpty: false, order: "asc", collapsed: [] } }, ctx).groups.map((g) => [g.key || "none", g.count]));
  assert.equal(counts(at("paid"))["not-started"], 0);
  const move = boardMove(st, "paid", "paid", "not-started");
  assert.deepEqual(move, { value: "not-started" });
  assert.equal(counts(at(move!.value))["not-started"], 1);
  assert.equal(counts(at(undefined)).none, 1);
});
