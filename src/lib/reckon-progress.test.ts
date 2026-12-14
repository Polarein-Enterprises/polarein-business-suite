import assert from "node:assert/strict";
import { test } from "node:test";
import { reckonProgress, type ReckonTask } from "./reckon-progress";

const t = (id: string, status: ReckonTask["status"], milestoneId: string | null = "m1", parentId: string | null = null): ReckonTask => ({ id, status, milestoneId, parentId });

test("only done counts as done; cancelled is out of the total; % floors", () => {
  const p = reckonProgress([t("a", "done"), t("b", "in_review"), t("c", "todo"), t("d", "cancelled")], [{ id: "m1", name: "7.0", dueDate: null }]);
  assert.deepEqual([p.done, p.total, p.percent], [1, 3, 33]);
  assert.equal(p.byStatus.cancelled, 1);
  assert.equal(p.byStatus.backlog, 0);
  assert.deepEqual(p.milestones, [{ id: "m1", name: "7.0", dueDate: null, done: 1, total: 3, percent: 33 }]);
});

test("never 100 until every task is done; no tasks is null", () => {
  const many = Array.from({ length: 199 }, (_, i) => t(`d${i}`, "done"));
  assert.equal(reckonProgress([...many, t("x", "todo")], []).percent, 99);
  const empty = reckonProgress([t("c", "cancelled")], [{ id: "m1", name: "7.0", dueDate: null }]);
  assert.deepEqual([empty.total, empty.percent, empty.milestones[0].percent], [0, null, null]);
});

test("subtasks count instead of their parent; a cancelled parent drops its subtasks", () => {
  const p = reckonProgress([t("p", "todo"), t("s1", "done", "m1", "p"), t("s2", "todo", "m1", "p"), t("q", "cancelled"), t("s3", "done", "m1", "q")], []);
  assert.deepEqual([p.done, p.total], [1, 2]);
  // A parent whose subtasks are all cancelled is a work item again.
  assert.deepEqual([reckonProgress([t("p", "done"), t("s", "cancelled", "m1", "p")], []).total], [1]);
});

test("tasks without a milestone count overall but in no module", () => {
  const p = reckonProgress([t("a", "done", null), t("b", "todo", "m2")], [{ id: "m2", name: "7.1", dueDate: "2027-01-02" }]);
  assert.deepEqual([p.done, p.total], [1, 2]);
  assert.deepEqual([p.milestones[0].done, p.milestones[0].total], [0, 1]);
});
