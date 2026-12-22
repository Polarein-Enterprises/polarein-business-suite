"use server";
/*
 * PBS-7.2 rows: the sub-items of rows about to be trashed (TB-17 logic 5) and "Move to table" (TB-1): rows and their
 * sub-items go to another table with a new row number; values follow the columns with the same name and type; links drop.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { refresh as refreshRoute } from "next/cache";
import { z } from "zod";
import type { Prop, PropConfig } from "@/lib/props/types";
import { matchRowFields } from "@/lib/row-move";
import { AppError } from "./app-error";
import { db, schema } from "./db";
import { hiddenPropIds } from "./hidden-props";
import { homeUnder, lockAndFindLoop } from "./page-tree";
import { lastSiblingPosition, requirePage } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";
import { loadProps, lockRows, nextRowNumbers, recompute, rowsChanged, tableNotify } from "./table-engine";
import { subItemIds } from "./sub-items";

const { databaseProps, objectLinks, pages, recurrences, rowLinks } = schema;
const uuid = z.string().uuid();
const rowList = z.array(uuid).min(1).max(1000);
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: "Some of that isn't valid." };
    console.error(e);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}

/** How many live sub-items (at any depth) these rows have beyond themselves: "Also delete N sub-items?". */
export async function countSubItems(rowIds: string[]) {
  return run(async () => {
    const user = await getCurrentUser();
    const ids = rowList.parse(rowIds);
    for (const id of ids) await requirePage(user, id, "view");
    return (await subItemIds(db, ids)).length;
  });
}

async function plan(user: CurrentUser, rowIds: string[], targetId: string) {
  const ids = rowList.parse(rowIds);
  const target = await requirePage(user, uuid.parse(targetId), "edit");
  if (target.kind !== "database" || target.deletedAt) throw new AppError("VALIDATION", "Choose a table to move the rows to.");
  const rows = [];
  for (const id of ids) rows.push(await requirePage(user, id, "edit"));
  const sourceId = rows[0].parentId;
  if (!sourceId || rows.some((r) => r.parentId !== sourceId || r.deletedAt)) throw new AppError("VALIDATION", "Move rows of one table at a time.");
  if (sourceId === target.id) throw new AppError("VALIDATION", "Those rows are already in that table.");
  const source = await requirePage(user, sourceId, "edit");
  if (source.kind !== "database") throw new AppError("VALIDATION", "Those aren't table rows.");
  // 7.6 AC-25: a value hidden from the mover must not land in a table where they could read it.
  if ((await hiddenPropIds(user, source.id)).size) throw new AppError("FORBIDDEN", "Some fields of this table are hidden from you, so you can't move its rows.");
  const extra = await subItemIds(db, ids);
  for (const id of extra) rows.push(await requirePage(user, id, "edit"));
  const hidden = await hiddenPropIds(user, target.id);
  const from = (await loadProps(db, source.id)) as unknown as Prop[];
  const to = ((await loadProps(db, target.id)) as unknown as Prop[]).filter((p) => !hidden.has(p.id));
  return { source, target, rows, from, to, subItems: extra.length };
}

/** What the move will keep and lose, for the preview. */
export async function previewMoveRows(rowIds: string[], targetId: string) {
  return run(async () => {
    const p = await plan(await getCurrentUser(), rowIds, targetId);
    const match = matchRowFields(p.from, p.to, p.rows.map((r) => r.props ?? {}));
    return { rows: p.rows.length, subItems: p.subItems, matched: match.matched.map((m) => m.from.name), dropped: match.dropped };
  });
}

export async function moveRowsToTable(rowIds: string[], targetId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const p = await plan(user, rowIds, targetId);
    const ids = p.rows.map((r) => r.id);
    const moving = new Set(ids);
    await db.transaction(async (tx) => {
      // A row can't go into a table that sits on its own page (the tree would close on itself). Tree lock before row lock.
      for (const id of ids) if (await lockAndFindLoop(tx, user.workspaceId, id, p.target.id)) throw new AppError("VALIDATION", "A row can't go inside itself.");
      await lockRows(tx, user.workspaceId);
      // Read again under the lock: a cell saved, or a row moved or trashed, while the question was open counts.
      const fresh = await tx.select().from(pages).where(and(inArray(pages.id, ids), eq(pages.parentId, p.source.id), isNull(pages.deletedAt)));
      if (fresh.length !== ids.length || (await subItemIds(tx, ids)).some((id) => !moving.has(id))) throw new AppError("CONFLICT", "Those rows changed just now. Try again.");
      p.rows = ids.map((id) => fresh.find((r) => r.id === id)!);
      p.from = (await loadProps(tx, p.source.id)) as unknown as Prop[];
      const hidden = await hiddenPropIds(user, p.target.id);
      p.to = ((await loadProps(tx, p.target.id)) as unknown as Prop[]).filter((x) => !hidden.has(x.id));
      const home = await homeUnder(tx, p.target.id, p.target);
      let position = await lastSiblingPosition(p.target, p.target.id, tx);
      const links = await tx.select().from(rowLinks).where(sql`${inArray(rowLinks.fromRowId, ids)} or ${inArray(rowLinks.toRowId, ids)}`);
      const match = matchRowFields(p.from, p.to, p.rows.map((r) => r.props ?? {}));
      // Nesting among the moved rows is kept when the target has sub-items on.
      const parentOf = (list: Prop[]) => list.find((x) => x.type === "relation" && (x.config as PropConfig).relation?.parentItem);
      const oldParent = parentOf(p.from);
      const newParent = parentOf(p.to);
      const nest = oldParent && newParent ? links.filter((l) => l.propId === oldParent.id && moving.has(l.fromRowId) && moving.has(l.toRowId)) : [];
      if (links.length) await tx.delete(rowLinks).where(inArray(rowLinks.id, links.map((l) => l.id)));
      await tx.delete(objectLinks).where(inArray(objectLinks.fromRowId, ids));
      const numbers = await nextRowNumbers(tx, p.target.id, ids.length);
      for (const [i, r] of p.rows.entries()) {
        position = generateKeyBetween(position, null);
        await tx.update(pages).set({ parentId: p.target.id, position, rowNumber: numbers[i], props: match.values[i], computed: {}, updatedAt: new Date() }).where(eq(pages.id, r.id));
        // The row and everything on it follows the target table's home.
        await tx.execute(sql`
          with recursive sub as (select id from pages where id = ${r.id} union select c.id from pages c join sub on c.parent_id = sub.id)
          update pages set teamspace_id = ${home.teamspaceId}, owner_id = ${home.ownerId} where id in (select id from sub)`);
      }
      for (const l of nest) {
        const pair = (newParent!.config as PropConfig).relation?.pairedPropId;
        await tx.insert(rowLinks).values([
          { propId: newParent!.id, fromRowId: l.fromRowId, toRowId: l.toRowId, position: l.position, createdBy: user.id },
          ...(pair ? [{ propId: pair, fromRowId: l.toRowId, toRowId: l.fromRowId, position: l.position, createdBy: user.id }] : []),
        ]).onConflictDoNothing();
      }
      // A repeating row repeats in its new table, on the column of the same name.
      for (const rec of await tx.select().from(recurrences).where(inArray(recurrences.rowId, ids))) {
        const dateId = (rec.schedule as { datePropId?: string }).datePropId;
        const to = match.matched.find((m) => m.from.id === dateId)?.to.id;
        await tx.update(recurrences).set({ databasePageId: p.target.id, schedule: dateId ? { ...rec.schedule, datePropId: to ?? null } : rec.schedule }).where(eq(recurrences.id, rec.id));
      }
      await recompute(tx, p.target, ids);
      // Rows that linked to a moved row, or were linked by one, lost a link: their totals and those reading them.
      const others = [...new Set(links.flatMap((l) => [l.fromRowId, l.toRowId]).filter((id) => !moving.has(id)))];
      if (others.length) {
        const parents = await tx.select({ id: pages.id, parentId: pages.parentId }).from(pages).where(and(inArray(pages.id, others), isNull(pages.deletedAt)));
        const byTable = new Map<string, string[]>();
        for (const o of parents) if (o.parentId) byTable.set(o.parentId, [...(byTable.get(o.parentId) ?? []), o.id]);
        for (const [tableId, list] of byTable) await recompute(tx, { id: tableId, workspaceId: user.workspaceId }, list);
        await rowsChanged(tx, others);
      }
      // Rollups over the whole of either table.
      await rowsChanged(tx, ids);
      for (const tableId of new Set([p.source.id, p.target.id, ...(await tx.select({ t: databaseProps.databasePageId }).from(databaseProps).where(inArray(databaseProps.id, [...new Set(links.map((l) => l.propId))]))).map((x) => x.t)])) await tableNotify(tx, tableId);
    });
    refreshRoute();
    return { moved: ids.length };
  });
}
