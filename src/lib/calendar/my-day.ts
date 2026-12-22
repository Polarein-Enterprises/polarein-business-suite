/*
 * 7.4 Calendar: the My day rules (decision D16, decisions 8, 16, 18), pure. The server gathers the items through the
 * viewer's own access; this decides which section each lands in. Nothing here reads a database.
 */
import { addDays, itemDays, sortDay, type AgendaItem } from "./agenda";

export type MyDay = { overdue: AgendaItem[]; today: AgendaItem[]; undated: AgendaItem[] };

/** Rows changed within this many days count for "No date, changed this week". */
export const UNDATED_DAYS = 7;

/**
 * Overdue: a table row whose last day is before today and whose Status is not in the Complete group. A table with no Status
 * (done null or unknown) shows today's rows only, so its past rows are neither overdue nor listed. Most recent first.
 * Today: everything that touches today; all-day first, then by start. Undated rows come already filtered by the server.
 */
export function buildMyDay(input: { items: AgendaItem[]; undated: AgendaItem[]; today: string; timeZone: string }): MyDay {
  const overdue: { item: AgendaItem; last: string }[] = [];
  const today: AgendaItem[] = [];
  for (const item of input.items) {
    const { first, last } = itemDays(item, input.timeZone);
    if (last < input.today) {
      if (item.kind === "table" && item.done === false) overdue.push({ item, last });
    } else if (first <= input.today) today.push(item);
  }
  overdue.sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : a.item.title.localeCompare(b.item.title)));
  return { overdue: overdue.map((o) => o.item), today: sortDay(today), undated: input.undated };
}

/** The oldest change time that still counts as "this week". */
export const undatedSince = (now: Date) => new Date(now.getTime() - UNDATED_DAYS * 86_400_000);

/** Row range the server asks T5 for: far enough back to find overdue rows, at most 62 days (MAX_RANGE_DAYS) in all. */
export function overdueRange(today: string): { from: string; to: string } {
  return { from: `${addDays(today, -60)}T00:00:00Z`, to: `${addDays(today, 2)}T00:00:00Z` };
}
