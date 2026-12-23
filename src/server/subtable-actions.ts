"use server";

/*
 * Tables inside table cells. A row is a page, so a row's table is an inline database in that page's body: made here
 * (src/server/inline-table.ts) and placed in the body through the collab server (collab-append.ts).
 */
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { SUBTABLE_TEMPLATES, resolveSubtable, templateOf } from "@/lib/subtable";
import { appendBlocks } from "./collab-append";
import { db, schema } from "./db";
import { insertInlineDatabase } from "./inline-table";
import { AppError, requirePage, requireUnlocked } from "./pages";
import { hiddenPropIds } from "./hidden-props";
import { getCurrentUser } from "./session";
import { tableNotify, lockRows } from "./table-engine";
import { inlineChildren } from "./subtable";

const { pages, databaseProps, databaseViews } = schema;
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

const firstViewId = async (databaseId: string) =>
  (await db.select({ id: databaseViews.id }).from(databaseViews).where(eq(databaseViews.databasePageId, databaseId)).orderBy(sql`${databaseViews.position} collate "C"`).limit(1))[0]?.id ?? "";

/**
 * A table in a row's page. With `propId` (a Sub-table column): the row's table for that column, made on first use from the
 * column's template, or the page's only inline database if it already has exactly one. Without: a new default table
 * (the "/" menu's "Table in this row"). `placed` is false when the page body couldn't be reached; the table still belongs to the row.
 */
export async function ensureRowTable(input: { rowId: string; propId?: string }): Promise<Result<{ databaseId: string; viewId: string; created: boolean; placed: boolean }>> {
  try {
    const user = await getCurrentUser();
    const v = z.object({ rowId: z.uuid(), propId: z.string().max(64).optional() }).parse(input);
    const row = await requirePage(user, v.rowId, "edit");
    if (row.deletedAt) throw new AppError("CONFLICT", "Restore this row from Trash first.");
    const parent = row.parentId ? await requirePage(user, row.parentId, "view") : null;
    if (parent?.kind !== "database") throw new AppError("VALIDATION", "Only a row of a table can hold a table here.");
    const all = await db.select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, config: databaseProps.config }).from(databaseProps).where(eq(databaseProps.databasePageId, parent.id));
    const hidden = await hiddenPropIds(user, parent.id); // 7.6 AC-25
    const prop = v.propId && !hidden.has(v.propId) ? all.find((p) => p.id === v.propId && p.type === "subtable") : undefined;
    if (v.propId && !prop) throw new AppError("NOT_FOUND", "That Sub-table column no longer exists.");
    const rowProps = (row.props ?? {}) as Record<string, unknown>;
    if (prop) {
      const kids = (await inlineChildren([row.id])).get(row.id) ?? [];
      const found = resolveSubtable(rowProps[prop.id], all.filter((p) => p.type === "subtable").map((p) => rowProps[p.id]), kids);
      if (found) {
        if (rowProps[prop.id] !== found) await db.update(pages).set({ props: sql`coalesce(${pages.props}, '{}'::jsonb) || jsonb_build_object(${prop.id}::text, ${found}::text)` }).where(eq(pages.id, row.id));
        return { ok: true, data: { databaseId: found, viewId: await firstViewId(found), created: false, placed: true } };
      }
    }
    requireUnlocked(row); // only from here on is the row's body written
    const blockId = crypto.randomUUID();
    const made = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      const r = await insertInlineDatabase(tx, {
        host: row,
        userId: user.id,
        blockId,
        title: prop?.name,
        ...(prop ? { columns: SUBTABLE_TEMPLATES[templateOf(prop as { config?: { subtable?: { template?: string } } })].columns } : {}),
      });
      if (prop) await tx.update(pages).set({ props: sql`coalesce(${pages.props}, '{}'::jsonb) || jsonb_build_object(${prop.id}::text, ${r.databaseId}::text)` }).where(eq(pages.id, row.id));
      return r;
    });
    let placed = true;
    try {
      await appendBlocks(row.id, [{ type: "inlineTable", id: blockId, databaseId: made.databaseId, viewId: made.viewId }]);
    } catch {
      placed = false;
    }
    await tableNotify(db, parent.id); // open copies of the table show the new count
    return { ok: true, data: { ...made, created: true, placed } };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: "That row or column isn't valid." };
    throw e;
  }
}
