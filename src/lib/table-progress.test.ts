import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop } from "./props/types";
import { tableProgress } from "./table-progress";

const status: Prop = {
  id: "st",
  name: "Status",
  type: "status",
  config: {},
  description: null,
  options: [
    { id: "backlog", name: "Backlog", color: "gray", group: "todo" },
    { id: "todo", name: "To do", color: "blue", group: "todo" },
    { id: "review", name: "In review", color: "purple", group: "in_progress" },
    { id: "done", name: "Done", color: "green", group: "complete" },
    { id: "shipped", name: "Shipped", color: "teal", group: "complete" },
    { id: "cancelled", name: "Cancelled", color: "red", group: "complete" },
  ],
};
const mod: Prop = { id: "m", name: "Module", type: "select", config: {}, description: null, options: [{ id: "a", name: "7.0 A", color: "blue" }, { id: "b", name: "7.1 B", color: "pink" }] };
const due: Prop = { id: "due", name: "Due", type: "date", config: {}, description: null, options: [] };
const row = (st: string | null, m: string, d?: string) => ({ props: { ...(st ? { st } : {}), m, ...(d ? { due: d } : {}) } });

test("progress from a table: Complete group only, cancelled out of done and total", () => {
  const rows = [row("done", "a", "2027-01-02"), row("shipped", "a", "2027-01-20"), row("review", "a"), row("cancelled", "a"), row("backlog", "b"), row(null, "b"), row("cancelled", "b")];
  const p = tableProgress([status, mod, due], rows)!;
  assert.deepEqual([p.done, p.total, p.percent], [2, 5, 40]); // done + shipped of 5 (2 cancelled left out; no status is open)
  assert.equal(p.byStatus.find((s) => s.id === "cancelled")!.count, 2);
  assert.deepEqual(p.modules.map((m) => [m.name, m.done, m.total, m.percent, m.dueDate]), [["7.0 A", 2, 3, 66, "2027-01-20"], ["7.1 B", 0, 2, 0, null]]);
});

test("progress from a table: floors, null with nothing in scope or no status column", () => {
  assert.equal(tableProgress([status], [row("done", "a"), row("done", "a"), row("todo", "a")])!.percent, 66);
  assert.equal(tableProgress([status], [row("cancelled", "a")])!.percent, null);
  assert.equal(tableProgress([mod], [row("done", "a")]), null);
});
