/*
 * TB-17 (sub-items): how the loaded rows of a view nest under their "Parent item" link, in table and list views.
 * The server decides what a row's parent may be (relations.ts); this only draws it.
 */
type R = { id: string; props: Record<string, unknown> };

/** The row's parent as the view received it (a link item, or a bare id). */
export function parentRef(row: Pick<R, "props">, propId: string): { id: string; title: string } | null {
  const raw = row.props[propId];
  const x = Array.isArray(raw) ? (raw[0] as string | { id?: string; title?: string } | undefined) : undefined;
  const id = typeof x === "string" ? x : x?.id;
  return id ? { id, title: (typeof x === "object" && x?.title) || "" } : null;
}

/** `outside`: the title of a parent that isn't among these rows (filtered out), shown in grey by the child. */
export type SubItem<T> = { row: T; depth: number; hasChildren: boolean; outside?: string };

/** Nests rows under their parent row when a table has a Parent item self-relation and `mode` isn't "flat". */
export function orderSubItems<T extends R>(rows: T[], parentPropId: string | undefined, mode: "nested" | "flat" | "top" | undefined, collapsed: Set<string>): SubItem<T>[] {
  if (!parentPropId || mode === "flat") return rows.map((row) => ({ row, depth: 0, hasChildren: false }));
  const rowIds = new Set(rows.map((r) => r.id));
  const childrenOf = new Map<string, T[]>();
  const outside = new Map<string, string>();
  const roots: T[] = [];
  for (const r of rows) {
    const p = parentRef(r, parentPropId);
    if (p && p.id !== r.id && rowIds.has(p.id)) childrenOf.set(p.id, [...(childrenOf.get(p.id) ?? []), r]);
    else {
      roots.push(r);
      if (p?.title && p.id !== r.id) outside.set(r.id, p.title);
    }
  }
  // H4: rows in a parent cycle never hang off a root; the first of each stands in as one, so none disappear.
  const reach = new Set<string>();
  const mark = (id: string) => {
    if (reach.has(id)) return;
    reach.add(id);
    for (const k of childrenOf.get(id) ?? []) mark(k.id);
  };
  for (const r of roots) mark(r.id);
  for (const r of rows)
    if (!reach.has(r.id)) {
      roots.push(r);
      mark(r.id);
    }
  const item = (row: T, depth: number): SubItem<T> => ({ row, depth, hasChildren: (childrenOf.get(row.id)?.length ?? 0) > 0, ...(outside.has(row.id) ? { outside: outside.get(row.id) } : {}) });
  if (mode === "top") return roots.map((r) => item(r, 0));
  const out: SubItem<T>[] = [];
  const seen = new Set<string>();
  const walk = (r: T, depth: number) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    out.push(item(r, depth));
    if (!collapsed.has(r.id)) for (const k of childrenOf.get(r.id) ?? []) walk(k, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return out;
}

/** Would putting `id` under `parentId` put a row inside itself? Looks up the loaded rows only; the server checks all of them. */
export function wouldLoop(rows: R[], parentPropId: string, id: string, parentId: string): boolean {
  const by = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>();
  for (let at: string | undefined = parentId; at && !seen.has(at); ) {
    if (at === id) return true;
    seen.add(at);
    const r = by.get(at);
    at = r ? parentRef(r, parentPropId)?.id : undefined;
  }
  return false;
}
