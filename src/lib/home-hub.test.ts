import assert from "node:assert/strict";
import { test } from "node:test";
import { dateLabel, groupTasks } from "./home-hub";

const t = (id: string, due: string | null) => ({ id, title: id, tableId: "t", tableTitle: "T", due, status: "Open", overdue: !!due && due < "2026-12-16" });

test("tasks group by overdue, today, upcoming, no date and the limit cuts in that order", () => {
  const list = [t("a", "2026-12-10"), t("b", "2026-12-16"), t("c", "2026-12-20"), t("d", null)];
  assert.deepEqual(groupTasks(list, "2026-12-16", 10).map((g) => [g.key, g.tasks.length]), [["overdue", 1], ["today", 1], ["upcoming", 1], ["undated", 1]]);
  assert.deepEqual(groupTasks(list, "2026-12-16", 2).map((g) => g.key), ["overdue", "today"]);
});

test("date labels", () => {
  assert.equal(dateLabel("2026-12-16", "2026-12-16"), "Today");
  assert.equal(dateLabel("2026-12-17", "2026-12-16"), "Tomorrow");
  assert.equal(dateLabel("2026-12-15", "2026-12-16"), "Yesterday");
});
