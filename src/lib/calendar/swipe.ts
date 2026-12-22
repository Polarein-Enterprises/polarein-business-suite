import { addDays } from "./agenda";

type Pt = { x: number; y: number; t: number };

/** +1 (next) for a leftward swipe, -1 (previous) for a rightward one, 0 otherwise: over 60 px, mostly sideways, under 600 ms (a long press is not a swipe). */
export function touchSwipe(start: Pt, end: Pt): 1 | -1 | 0 {
  const dx = end.x - start.x;
  if (end.t - start.t > 600 || Math.abs(dx) <= 60 || Math.abs(dx) <= 2 * Math.abs(end.y - start.y)) return 0;
  return dx < 0 ? 1 : -1;
}

/** Move a day by one day, week or month, keeping the day of the month where the month is shorter. */
export function shiftDay(ymd: string, unit: "day" | "week" | "month", dir: number): string {
  if (unit !== "month") return addDays(ymd, dir * (unit === "week" ? 7 : 1));
  const d = new Date(`${ymd}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + dir);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}
