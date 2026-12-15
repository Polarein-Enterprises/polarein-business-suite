import { generateKeyBetween } from "fractional-indexing";
/** Page tree helpers shared by the server and the sidebar. Pure, so they're tested on their own. */
export type PageNode = {
  id: string;
  parentId: string | null;
  teamspaceId: string | null;
  title: string;
  iconEmoji: string | null;
  position: string;
  /** 7.2: "database" draws the table icon, "dashboard" draws dashboard icon; "synced" is hidden. */
  /** The sidebar sets it: false hides Rename, Move and Trash (only edit access can change a page). */
  canEdit?: boolean;
  kind?: "page" | "database" | "synced" | "dashboard" | "meeting";
};
export type TreeNode = PageNode & { children: TreeNode[] };

/** Byte order, matching `collate "C"` in Postgres. localeCompare would put "a" before "B". */
export const byPosition = (a: { position: string }, b: { position: string }) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0;

/** Groups flat rows into trees, one list of roots per home ("ts:<id>" or "mine"). Orphans become roots. */
export function buildTrees(rows: PageNode[]): Map<string, TreeNode[]> {
  const nodes = new Map(rows.map((r) => [r.id, { ...r, children: [] as TreeNode[] }]));
  const homes = new Map<string, TreeNode[]>();
  for (const n of [...nodes.values()].sort(byPosition)) {
    const parent = n.parentId ? nodes.get(n.parentId) : undefined;
    if (parent) parent.children.push(n);
    else {
      const key = n.teamspaceId ? `ts:${n.teamspaceId}` : "mine";
      homes.set(key, [...(homes.get(key) ?? []), n]);
    }
  }
  return homes;
}

/** True when `candidate` is `pageId` itself or sits anywhere below it: moving there would make a loop. */
export function isSelfOrDescendant(parents: Map<string, string | null>, pageId: string, candidate: string | null): boolean {
  for (let cur = candidate, hops = 0; cur && hops < 10_000; cur = parents.get(cur) ?? null, hops++) {
    if (cur === pageId) return true;
  }
  return false;
}

export type PageMove = { pageId: string; parentId: string | null; teamspaceId: string | null; beforeId?: string | null; afterId?: string | null };

/**
 * The rows after a move, as the server will store it (the optimistic sidebar): under `parentId`, or at the top of
 * `teamspaceId` (null: My pages), between `beforeId` and `afterId`, or last when neither is given.
 * Unchanged when the page is missing or the keys are unusable.
 */
export function movePageRows<T extends PageNode>(rows: T[], m: PageMove): T[] {
  if (!rows.some((r) => r.id === m.pageId)) return rows;
  const parent = m.parentId ? rows.find((r) => r.id === m.parentId) : undefined;
  const teamspaceId = parent ? parent.teamspaceId : m.teamspaceId;
  const pos = (id: string | null | undefined) => (id ? (rows.find((r) => r.id === id)?.position ?? null) : null);
  const last = rows
    .filter((r) => r.id !== m.pageId && (m.parentId ? r.parentId === m.parentId : !r.parentId && r.teamspaceId === teamspaceId))
    .sort(byPosition)
    .at(-1);
  const append = m.beforeId === undefined && m.afterId === undefined;
  try {
    const position = generateKeyBetween(append ? (last?.position ?? null) : pos(m.beforeId), append ? null : pos(m.afterId));
    return rows.map((r) => (r.id === m.pageId ? { ...r, parentId: m.parentId, teamspaceId, position } : r));
  } catch {
    return rows;
  }
}
