/* Meetings list grouping (spec List logic): Today, Yesterday, This week (from Monday), then by month, in the workspace time zone. */

/** "2026-12-15" for the day `at` falls on in `timeZone`. */
export const dayKey = (at: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export function groupLabel(heldAt: Date, timeZone: string, now = new Date()): string {
  const today = dayKey(now, timeZone);
  const diff = Math.round((Date.parse(today) - Date.parse(dayKey(heldAt, timeZone))) / 86_400_000);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  const weekday = (new Date(today).getUTCDay() + 6) % 7; // Monday 0
  if (diff <= weekday) return "This week";
  const sameYear = today.slice(0, 4) === dayKey(heldAt, timeZone).slice(0, 4);
  return new Intl.DateTimeFormat("en-GB", { month: "long", ...(sameYear ? {} : { year: "numeric" }), timeZone }).format(heldAt);
}

/** "42 min", "1 h 5 min"; null for nothing recorded. */
export function duration(ms: number): string | null {
  const min = Math.round(ms / 60_000);
  if (ms <= 0) return null;
  if (min < 1) return "Under 1 min";
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}
