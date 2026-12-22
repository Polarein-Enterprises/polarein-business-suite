import "server-only";
/*
 * 7.7 SN-3: body and row matches for the command palette, shown below the unchanged title results. Up to 30 candidates,
 * an 800 ms budget (a slow answer is empty and says so, the title results still show), the top 8 returned. `recentIds`
 * is the sidebar's Recent list (Q3): a match the person opened lately ranks above a better match never opened.
 */
import { parseSearchQuery } from "../../lib/search/query";
import type { CurrentUser } from "../session";
import { runSearch, type SearchItem } from "./workspace-search";

export const QUICK_BUDGET_MS = 800;
export const QUICK_TOP = 8;

export async function quickSearch(user: CurrentUser, query: string, o: { recentIds?: string[]; budgetMs?: number; top?: number } = {}): Promise<{ items: SearchItem[]; slow: boolean }> {
  const parsed = parseSearchQuery(typeof query === "string" ? query : "");
  if (!parsed.tsquery) return { items: [], slow: false };
  let timer: NodeJS.Timeout | undefined;
  const slow = new Promise<null>((r) => (timer = setTimeout(() => r(null), o.budgetMs ?? QUICK_BUDGET_MS)));
  try {
    const res = await Promise.race([runSearch(user, parsed, "fts", { types: ["page", "row"], limit: 30 }), slow]);
    if (!res) return { items: [], slow: true };
    const recent = new Set((o.recentIds ?? []).slice(0, 100));
    const boosted = res.items.filter((i) => recent.has(i.id)).concat(res.items.filter((i) => !recent.has(i.id)));
    return { items: boosted.slice(0, o.top ?? QUICK_TOP), slow: false };
  } finally {
    clearTimeout(timer);
  }
}
