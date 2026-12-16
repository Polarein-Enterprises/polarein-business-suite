/** Pure helpers for the home's My tasks widget (tested in home-layout.test.ts). */
import type { Task } from "./components";

export type TaskGroup = { key: "overdue" | "today" | "upcoming" | "undated"; label: string; tasks: Task[] };

/** Tasks (already earliest-due first) split into Overdue / Today / Upcoming / No date, cut to `limit` in that order. */
export function groupTasks(tasks: Task[], today: string, limit: number): TaskGroup[] {
  const defs: [TaskGroup["key"], string, (t: Task) => boolean][] = [
    ["overdue", "Overdue", (t) => !!t.due && t.due < today],
    ["today", "Due today", (t) => t.due === today],
    ["upcoming", "Upcoming", (t) => !!t.due && t.due > today],
    ["undated", "No date", (t) => !t.due],
  ];
  let left = limit;
  const out: TaskGroup[] = [];
  for (const [key, label, test] of defs) {
    const list = tasks.filter(test).slice(0, left);
    left -= list.length;
    if (list.length) out.push({ key, label, tasks: list });
  }
  return out;
}

/** "Today", "Tomorrow", "Yesterday", else "Mon, 21 Dec" (year when it isn't this one). `iso` and `today` are YYYY-MM-DD. */
export function dateLabel(iso: string, today: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  const t = new Date(`${today}T00:00:00Z`);
  const diff = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: d.getUTCFullYear() === t.getUTCFullYear() ? undefined : "numeric", timeZone: "UTC" });
}
