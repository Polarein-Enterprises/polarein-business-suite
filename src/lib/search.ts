/* Title search (workspace-plan 2C): the pure part of src/server/search.ts, kept here so it can be tested. */
import type { Level } from "./access";

/** A title match (hit) or one of its ancestors, as the search query returns them. */
export type SearchRow = { id: string; parentId: string | null; title: string; iconEmoji: string | null; kind: string; lastEditedAt: Date | null; hit: boolean };
export type SearchHit = { id: string; title: string; iconEmoji: string | null; kind: string; parent: string | null; /** Where it opens when not /p/<id> (a meeting hit opens at the matching line). */ href?: string };

/**
 * Hits the person can open (a level from src/lib/access.ts), most recently edited first. The parent's title
 * is shown only when they can open the parent too, so a restricted page's name never leaks through a child.
 */
export function pickHits(rows: SearchRow[], levels: Map<string, Level | null>, limit = 20): SearchHit[] {
  const byId = new Map<string, SearchRow>();
  for (const r of rows) byId.set(r.id, { ...r, hit: r.hit || Boolean(byId.get(r.id)?.hit) });
  return [...byId.values()]
    .filter((r) => r.hit && levels.get(r.id))
    .sort((a, b) => (b.lastEditedAt?.getTime() ?? 0) - (a.lastEditedAt?.getTime() ?? 0))
    .slice(0, limit)
    .map((r) => {
      const parent = r.parentId ? byId.get(r.parentId) : undefined;
      return { id: r.id, title: r.title, iconEmoji: r.iconEmoji, kind: r.kind, parent: parent && levels.get(parent.id) ? parent.title || "Untitled" : null };
    });
}
