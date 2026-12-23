import "server-only";
/*
 * A teamspace's progress source: "From a table" (teamspaces.progress_table, counted by src/lib/table-progress.ts),
 * else Reckon (teamspaces.reckon_project, src/server/reckon.ts), else "Manual" (the hand-entered teamspaces.progress).
 * Callers check access to the teamspace first; the table is read for its counts only.
 * ponytail: reads every row of the table on each call; fine for hundreds of rows, cache or aggregate in SQL past that.
 */
import { and, eq, isNull } from "drizzle-orm";
import { tableProgress, type TableProgress } from "@/lib/table-progress";
import { db, schema } from "./db";
import { getProps } from "./databases";
import { hiddenPropIds } from "./hidden-props";
import { getReckonSync } from "./reckon";
import type { CurrentUser } from "./session";

const { pages } = schema;

export type TableSync = { ok: true; table: { id: string; title: string } | null; progress: TableProgress } | { ok: false; table: { id: string; title: string } | null };

/** The table's progress, or ok:false when it is gone (deleted, trashed) or has no status column. Never throws for those. */
export async function getTableProgress(tableId: string, hidden?: Set<string>): Promise<TableSync> {
  const [table] = await db.select({ id: pages.id, title: pages.title, kind: pages.kind }).from(pages).where(and(eq(pages.id, tableId), isNull(pages.deletedAt)));
  if (!table || table.kind !== "database") return { ok: false, table: null };
  const info = { id: table.id, title: table.title || "Untitled" };
  const [props, rows] = await Promise.all([getProps(table.id), db.select({ props: pages.props }).from(pages).where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt)))]);
  const progress = tableProgress(props as Parameters<typeof tableProgress>[0], rows, hidden);
  return progress ? { ok: true, table: info, progress } : { ok: false, table: info };
}

/**
 * The same for one reader's screen: someone who can't open the table gets the numbers for the whole of it, and neither its
 * name, its link nor its modules.
 */
export async function progressFor(user: CurrentUser, tableId: string): Promise<TableSync> {
  const t = await getTableProgress(tableId);
  if (!t.table) return t;
  const { openPageIds } = await import("./pages");
  if ((await openPageIds(user, [tableId])).has(tableId)) {
    const hidden = await hiddenPropIds(user, tableId);
    return hidden.size ? getTableProgress(tableId, hidden) : t;
  }
  return { ok: true, table: null, progress: t.ok ? { ...t.progress, byStatus: [], modules: [] } : { percent: null, done: 0, total: 0, byStatus: [], modules: [] } };
}

/** The one progress number for a teamspace, for anywhere that shows it (overview, Workspace page, components). */
export async function teamspaceProgress(ts: { progress: number | null; reckonProject: string | null; progressTable: string | null }): Promise<number | null> {
  if (ts.progressTable) {
    const t = await getTableProgress(ts.progressTable);
    return t.ok ? t.progress.percent : null;
  }
  if (!ts.reckonProject) return ts.progress;
  const r = await getReckonSync(ts.reckonProject);
  return r.ok ? r.progress.percent : null;
}
