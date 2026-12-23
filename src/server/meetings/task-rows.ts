/*
 * 7.3: the task rows that action items were sent to, as one person may see them. Shared by "Since last time" (brief.ts)
 * and Ask (ask.ts), so both agree on when a sent item is finished. Only rows the person can open are returned (one
 * check for all of them, the pages rule); the status is the table's first status column that isn't hidden from them
 * (7.6 AC-25). A row they can't open, or a hidden column, says nothing: the item keeps its own state.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { groupOf } from "../../lib/props/registry";
import { db, schema } from "../db";
import { hiddenPropIds } from "../hidden-props";
import type { User } from "./core";

const { databaseProps, pages } = schema;

export type TaskRow = { title: string; status: string | null; /** Its status is in the "complete" group. */ done: boolean; /** In Trash. */ trashed: boolean };

export async function taskRows(user: User, rowIds: (string | null)[]): Promise<Map<string, TaskRow>> {
  const ids = [...new Set(rowIds.filter((x): x is string => Boolean(x)))];
  const out = new Map<string, TaskRow>();
  if (!ids.length) return out;
  // Loaded here only: src/server/pages.ts is the web app's (as in tasks.ts).
  const canOpen = await (await import("../pages")).openPageIds(user as never, ids);
  if (!canOpen.size) return out;
  const rows = await db.select({ id: pages.id, title: pages.title, props: pages.props, parentId: pages.parentId, deletedAt: pages.deletedAt }).from(pages).where(and(inArray(pages.id, [...canOpen]), eq(pages.workspaceId, user.workspaceId)));
  const tables = [...new Set(rows.flatMap((r) => (r.parentId ? [r.parentId] : [])))];
  const [cols, hidden] = tables.length
    ? await Promise.all([db.select({ id: databaseProps.id, table: databaseProps.databasePageId, options: databaseProps.options }).from(databaseProps).where(and(inArray(databaseProps.databasePageId, tables), eq(databaseProps.type, "status"))).orderBy(sql`${databaseProps.position} collate "C"`), hiddenPropIds(user)])
    : [[], new Set<string>()];
  for (const r of rows) {
    const col = cols.find((c) => c.table === r.parentId && !hidden.has(c.id));
    const option = col?.options.find((o) => o.id === (r.props as Record<string, unknown> | null)?.[col.id]);
    out.set(r.id, { title: r.title, status: option?.name ?? null, done: Boolean(col && option && groupOf(col, option) === "complete"), trashed: Boolean(r.deletedAt) });
  }
  return out;
}
