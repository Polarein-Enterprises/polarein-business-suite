/** Page tree helpers shared by the server and the sidebar. Pure, so they're tested on their own. */
export type PageNode = {
  id: string;
  parentId: string | null;
  teamspaceId: string | null;
  title: string;
  iconEmoji: string | null;
  position: string;
  /** 7.2: "database" draws the table icon. */
  kind?: "page" | "database";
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
