/**
 * Progress from Reckon tasks. Pure, so it is tested on its own (reckon-progress.test.ts).
 *
 * The rule, taken from Reckon's own work-item rule (packages/metrics/src/rollup.ts, MATH_SPEC 3.1):
 * - only `done` counts as done; every other status is open;
 * - a cancelled task, or a subtask of a cancelled task, is out of scope: in neither done nor total;
 * - a task with live subtasks is not counted itself, its subtasks are (so work counts once);
 * - % = floor(100 × done / total), so it never shows 100 before the last task is done. No tasks: null.
 * This is a task count. Reckon's own dial weights by effort, so the two can differ.
 */

/** Reckon's task statuses, in its board order, with its own labels (components/tasks/model.ts). */
export const RECKON_STATUS_LABEL = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  cancelled: "Cancelled",
} as const;
export type ReckonStatus = keyof typeof RECKON_STATUS_LABEL;

export type ReckonTask = { id: string; parentId: string | null; milestoneId: string | null; status: ReckonStatus };
export type ReckonMilestone = { id: string; name: string; dueDate: string | null };

export type Tally = { done: number; total: number; percent: number | null };

const tally = (items: ReckonTask[]): Tally => {
  const done = items.filter((t) => t.status === "done").length;
  return { done, total: items.length, percent: items.length ? Math.floor((100 * done) / items.length) : null };
};

/** Live, leaf-level tasks (Reckon's "work items"). */
export function workItems(tasks: ReckonTask[]): ReckonTask[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const parent = (t: ReckonTask) => (t.parentId && t.parentId !== t.id ? byId.get(t.parentId) : undefined);
  const live = tasks.filter((t) => t.status !== "cancelled" && parent(t)?.status !== "cancelled");
  const hasLiveChild = new Set(live.map((t) => parent(t)?.id).filter(Boolean));
  return live.filter((t) => !hasLiveChild.has(t.id));
}

/** Overall tally, counts by status (every task, cancelled included), and one tally per milestone in the given order. */
export function reckonProgress(tasks: ReckonTask[], milestones: ReckonMilestone[]) {
  const items = workItems(tasks);
  const byStatus = Object.fromEntries(Object.keys(RECKON_STATUS_LABEL).map((s) => [s, 0])) as Record<ReckonStatus, number>;
  for (const t of tasks) byStatus[t.status]++;
  return {
    ...tally(items),
    byStatus,
    milestones: milestones.map((m) => ({ ...m, ...tally(items.filter((t) => t.milestoneId === m.id)) })),
  };
}
export type ReckonProgress = ReturnType<typeof reckonProgress>;
