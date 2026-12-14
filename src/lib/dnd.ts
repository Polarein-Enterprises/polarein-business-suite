/*
 * Drag-and-drop payloads. Each kind of drag carries its own MIME type, and every drop target checks the
 * type during dragover (when only `types` is readable), so page, people, member and teamspace drags never
 * land on each other's targets. Pure, so it is tested on its own.
 */

/** JSON string[]: user ids dragged from a people list. */
export const PEOPLE_MIME = "application/x-pbs-people";
/** JSON MemberRef: a teamspace member dragged out of the Team list (to Remove). */
export const MEMBER_MIME = "application/x-pbs-member";
/** JSON PageRef: a page row. */
export const PAGE_MIME = "application/x-pbs-page";
/** JSON string: a teamspace id (sidebar reorder). */
export const TEAMSPACE_MIME = "application/x-pbs-teamspace";

export type PageRef = { id: string; title: string };
export type MemberRef = { userId: string; name: string };

const isStr = (x: unknown): x is string => typeof x === "string";
export const isId = isStr;
export const isIdList = (x: unknown): x is string[] => Array.isArray(x) && x.every(isStr);
export const isPageRef = (x: unknown): x is PageRef => typeof x === "object" && x !== null && isStr((x as PageRef).id) && isStr((x as PageRef).title);
export const isMemberRef = (x: unknown): x is MemberRef => typeof x === "object" && x !== null && isStr((x as MemberRef).userId) && isStr((x as MemberRef).name);

/** True while dragging something of this kind. Works in dragover, where the data itself is hidden. */
export const carries = (dt: { types: readonly string[] } | null, mime: string) => Boolean(dt?.types.includes(mime));

/** Reads a payload on drop; null when it is missing, malformed or not the expected shape. */
export function readDrag<T>(dt: { getData: (mime: string) => string }, mime: string, guard: (x: unknown) => x is T): T | null {
  try {
    const v: unknown = JSON.parse(dt.getData(mime));
    return guard(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Dropping `dragId` before or after `targetId` in a list (`ids` in display order): the two neighbours it
 * lands between, for fractional-indexing. Null when nothing would move.
 */
export function dropNeighbours(ids: string[], dragId: string, targetId: string, where: "before" | "after"): { beforeId: string | null; afterId: string | null } | null {
  if (dragId === targetId) return null;
  const rest = ids.filter((id) => id !== dragId);
  const i = rest.indexOf(targetId);
  if (i < 0) return null;
  const at = where === "before" ? i : i + 1;
  const r = { beforeId: rest[at - 1] ?? null, afterId: rest[at] ?? null };
  const from = ids.indexOf(dragId);
  if (from >= 0 && (ids[from - 1] ?? null) === r.beforeId && (ids[from + 1] ?? null) === r.afterId) return null;
  return r;
}
