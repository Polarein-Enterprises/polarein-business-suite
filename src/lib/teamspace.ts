/** Teamspace overview helpers shared by the server page and the edit dialog. Pure, so they're tested on their own. */
export const STATUS_LABEL = { planning: "Planning", active: "Active", on_hold: "On hold", done: "Done" } as const;
export const VISIBILITY_LABEL = { open: "Open", closed: "Closed", private: "Private" } as const;

/** "2026-12-14" → "14 Dec 2026". Read and printed in UTC, so a date column never shifts a day with the time zone. */
export const formatDay = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "Start → target", either side may be missing; null when neither is set. */
export function formatDateRange(start: string | null, target: string | null): string | null {
  if (!start && !target) return null;
  return `${start ? formatDay(start) : "Not set"} → ${target ? formatDay(target) : "Not set"}`;
}

/** Total pages, pages edited in the last 7 days, and the latest edit. */
export function pageStats(rows: { lastEditedAt: Date | null }[], now = Date.now()) {
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  let last = 0;
  let thisWeek = 0;
  for (const r of rows) {
    const t = r.lastEditedAt?.getTime() ?? 0;
    if (t > weekAgo) thisWeek++;
    if (t > last) last = t;
  }
  return { total: rows.length, editedThisWeek: thisWeek, lastEditedAt: last ? new Date(last) : null };
}

const RELATIVE_UNITS = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]] as const;
const relative = new Intl.RelativeTimeFormat("en", { numeric: "always" });

/** "3 hours ago", "2 weeks ago"; under a minute is "Just now". */
export function timeAgo(d: Date, now = Date.now()): string {
  const s = Math.round((d.getTime() - now) / 1000);
  for (const [unit, size] of RELATIVE_UNITS) if (Math.abs(s) >= size) return relative.format(Math.trunc(s / size), unit);
  return "Just now";
}
