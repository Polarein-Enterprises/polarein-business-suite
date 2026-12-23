"use server";
/*
 * 7.2 relation and rollup server actions (TB-5, TB-6, package 3C):
 * - setRelationLinks: links/unlinks rows in `row_links` (two-way + recompute in one transaction).
 * - searchRelationTargets / listLinkableDatabases / getTargetDatabaseProps: pickers for cells & PropEditor.
 * - enableSubItems / enableDependencies: creates the paired self-relations (§3.6).
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { matchTitles, titleKeys } from "@/lib/grid-clipboard";
import { generateKeyBetween } from "fractional-indexing";
import { refresh as refreshRoute, revalidatePath } from "next/cache";
import { z } from "zod";
import type { Prop, PropConfig } from "@/lib/props/types";
import { db, schema } from "./db";
import { lockRows, nextRowNumbers, recompute } from "./table-engine";
import { requireColumnRoom } from "./table-limits";
import { changeColumns } from "./table-work";
import { getVisibleProps } from "./databases";
import { AppError, lastSiblingPosition, requirePage, requireUnlockedSchema } from "./pages";
import { OBJECT_KINDS } from "@/lib/object-links";
import { hiddenPropIds } from "./hidden-props";
import { refuseHidden } from "./prop-access";
import { kindsOf, searchObjects, setObjectLinks } from "./object-links";
import { listViewableDatabases, onlyViewable, recomputeLater, searchLinkableRows, setRowLinks, type LaterTotals, viewableRowIds } from "./relations";
import { getCurrentUser, type CurrentUser } from "./session";
import { homeUnder } from "./page-tree";

const { databaseProps, pages, rowLinks } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, refresh = true): Promise<Result<T>> {
  try {
    const data = await fn();
    if (refresh) revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();

/**
 * Updates the linked rows for one relation cell (two-way + recompute in one transaction). Returns the recomputed
 * rows ({id, computed}) for the view to merge; only the current route is re-run, not the whole app (M6).
 */
export async function setRelationLinks(rowId: string, propId: string, targetRowIds: string[], inView?: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const rId = uuid.parse(rowId);
    const pId = uuid.parse(propId);
    const targets = z.array(uuid).max(500).parse(targetRowIds);
    const [prop] = await db.select().from(databaseProps).where(eq(databaseProps.id, pId));
    if (!prop || prop.type !== "relation") throw new AppError("NOT_FOUND", "That relation column no longer exists.");
    await refuseHidden(user, prop); // 7.6 AC-25
    const database = await requirePage(user, prop.databasePageId, "edit");
    if (database.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
    const [row] = await db.select({ id: pages.id, parentId: pages.parentId }).from(pages).where(and(eq(pages.id, rId), eq(pages.parentId, database.id)));
    if (!row || !row.parentId) throw new AppError("VALIDATION", "That row isn't in this table.");
    const rows = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      return (prop.config as PropConfig)?.links
        ? setObjectLinks(tx, user, { id: row.id, parentId: row.parentId! }, prop as unknown as Prop, await kindsOf(tx, user, targets)) // 7.2.5: a relation that links any object
        : setRowLinks(tx, user, { id: row.id, parentId: row.parentId! }, prop as unknown as Prop, targets);
    });
    if (inView !== true) refreshRoute();
    return { rows: await onlyViewable(user, rows), local: inView === true };
  }, false);
}

const kindSchema = z.enum(OBJECT_KINDS);

/** The cell a picker leaves the links of out. 7.6 AC-25: not for a hidden column, or what is missing would name what it links. */
async function excluding(user: CurrentUser, exclude?: { rowId: string; propId: string }) {
  if (!exclude) return undefined;
  const ex = z.object({ rowId: uuid, propId: uuid }).parse(exclude);
  return (await hiddenPropIds(user)).has(ex.propId) ? undefined : ex;
}

/** The picker of a relation that links any object: one search over the kinds the field allows (empty `kinds`: all), 30 at a time. */
export async function searchLinkObjects(kinds: string[], query = "", cursor = 0, exclude?: { rowId: string; propId: string }) {
  const user = await getCurrentUser();
  const ex = await excluding(user, exclude);
  return searchObjects(user, z.array(kindSchema).max(7).parse(kinds), z.string().max(200).parse(query), z.number().int().min(0).max(100000).parse(cursor), ex);
}

const pasteInput = z.array(z.object({ rowId: uuid, propId: uuid, text: z.string().max(5000) })).max(1000, "Paste at most 1000 relation cells at a time.");

/**
 * Grid paste into relation columns (package 3D): each cell's text names rows of the related table by title
 * (matchTitles), matched only against rows this user can view. Cells with an unknown title are skipped and
 * returned in `rejected`; the rest link in one transaction (two-way + recompute, as setRelationLinks).
 */
export async function pasteRelationLinks(databaseId: string, input: z.input<typeof pasteInput>) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requirePage(user, uuid.parse(databaseId), "edit");
    if (database.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
    const cells = pasteInput.parse(input);
    if (!cells.length) return { rows: [], rejected: [] };
    const props = new Map(
      (await db.select().from(databaseProps).where(and(inArray(databaseProps.id, [...new Set(cells.map((c) => c.propId))]), eq(databaseProps.databasePageId, database.id), eq(databaseProps.type, "relation")))).map((p) => [p.id, p as unknown as Prop]),
    );
    const live = new Set(
      (await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, [...new Set(cells.map((c) => c.rowId))]), eq(pages.parentId, database.id), isNull(pages.deletedAt)))).map((r) => r.id),
    );
    // Per related table: its name (if this user can see it) and the viewable rows whose titles were pasted.
    const targets = new Map<string, { name: string; rows: { id: string; title: string }[] }>();
    for (const p of props.values()) {
      const t = p.config?.relation?.databaseId;
      if (!t || targets.has(t)) continue;
      const keys = [...new Set(cells.filter((c) => props.get(c.propId)?.config?.relation?.databaseId === t).flatMap((c) => titleKeys(c.text)))];
      const found = keys.length
        ? await db
            .select({ id: pages.id, title: pages.title, parentId: pages.parentId, accessRestricted: pages.accessRestricted })
            .from(pages)
            .where(and(eq(pages.parentId, t), isNull(pages.deletedAt), inArray(sql`lower(btrim(${pages.title}))`, keys)))
            .orderBy(sql`${pages.position} collate "C"`)
        : [];
      const [table] = await db.select({ id: pages.id, title: pages.title, parentId: pages.parentId, accessRestricted: pages.accessRestricted }).from(pages).where(eq(pages.id, t));
      const allowed = await viewableRowIds(user, table ? [table, ...found] : found);
      targets.set(t, { name: table && allowed.has(table.id) ? table.title || "Untitled" : "the related table", rows: found.filter((r) => allowed.has(r.id)) });
    }
    for (const id of await hiddenPropIds(user, database.id)) props.delete(id); // 7.6 AC-25: a hidden column answers as gone
    const rejected: { rowId: string; propId: string; error: string }[] = [];
    const ok: { rowId: string; prop: Prop; ids: string[] }[] = [];
    for (const c of cells) {
      const prop = props.get(c.propId);
      const target = prop?.config?.relation?.databaseId ? targets.get(prop.config.relation.databaseId) : undefined;
      if (!prop) rejected.push({ ...c, error: "That relation column no longer exists." });
      else if (!target) rejected.push({ ...c, error: `Set up ${prop.name}'s related table first.` });
      else if (!live.has(c.rowId)) rejected.push({ ...c, error: "That row isn't in this table." });
      else {
        const m = matchTitles(c.text, target.rows);
        if ("missing" in m) rejected.push({ ...c, error: `No row named "${m.missing.slice(0, 80)}" in ${target.name}.` });
        else ok.push({ rowId: c.rowId, prop, ids: m.ids });
      }
    }
    const rows = ok.length
      ? await db.transaction(async (tx) => {
        await lockRows(tx, user.workspaceId);
          const later: LaterTotals = new Map();
          // The ids come from rows just matched among those this person can open, so they aren't checked again one by one.
          for (const o of ok) await setRowLinks(tx, user, { id: o.rowId, parentId: database.id }, o.prop, o.ids, o.ids, later);
          return recomputeLater(tx, user.workspaceId, later);
        })
      : [];
    if (ok.length) refreshRoute();
    return { rows: await onlyViewable(user, rows), rejected: rejected.map(({ rowId, propId, error }) => ({ rowId, propId, error })) };
  }, false);
}

/** Searches rows in a related table that the viewer can open, 30 at a time, leaving out the rows `exclude` (the cell being edited) already links. */
export async function searchRelationTargets(targetDatabaseId: string, query = "", cursor = 0, exclude?: { rowId: string; propId: string }) {
  const user = await getCurrentUser();
  const ex = await excluding(user, exclude);
  return searchLinkableRows(user, uuid.parse(targetDatabaseId), z.string().max(200).parse(query), z.number().int().min(0).max(100000).parse(cursor), ex);
}

/** "Create new row" at the bottom of the picker: a row with this title in the related table, linked from `rowId` (two-way, recomputed). */
export async function createLinkedRow(rowId: string, propId: string, title: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const rId = uuid.parse(rowId);
    const pId = uuid.parse(propId);
    const name = z.string().trim().min(1, "Type a title for the new row.").max(500).parse(title);
    const [prop] = await db.select().from(databaseProps).where(eq(databaseProps.id, pId));
    if (!prop || prop.type !== "relation") throw new AppError("NOT_FOUND", "That relation column no longer exists.");
    await refuseHidden(user, prop); // 7.6 AC-25
    const database = await requirePage(user, prop.databasePageId, "edit");
    if (database.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
    const targetId = (prop.config as PropConfig)?.relation?.databaseId;
    if (!targetId) throw new AppError("VALIDATION", "Set up this relation's related table first.");
    const target = await requirePage(user, targetId, "edit");
    if (target.deletedAt || target.kind !== "database") throw new AppError("CONFLICT", "The related table is in Trash.");
    const [row] = await db.select({ id: pages.id, parentId: pages.parentId }).from(pages).where(and(eq(pages.id, rId), eq(pages.parentId, database.id)));
    if (!row?.parentId) throw new AppError("VALIDATION", "That row isn't in this table.");
    const out = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      const [rowNumber] = await nextRowNumbers(tx, target.id, 1);
      const position = generateKeyBetween(await lastSiblingPosition(target, target.id), null);
      const [made] = await tx
        .insert(pages)
        .values({ workspaceId: user.workspaceId, ...(await homeUnder(tx, target.id, target)), parentId: target.id, title: name, props: {}, position, rowNumber, createdBy: user.id, lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() })
        .returning({ id: pages.id, title: pages.title });
      await recompute(tx, target, [made.id]);
      const have = await tx.select({ id: rowLinks.toRowId }).from(rowLinks).where(and(eq(rowLinks.propId, pId), eq(rowLinks.fromRowId, rId)));
      const rel = (prop.config as PropConfig).relation!;
      const ids = rel.limit === 1 ? [made.id] : [...have.map((h) => h.id), made.id];
      const rows = await setRowLinks(tx, user, { id: row.id, parentId: row.parentId! }, prop as unknown as Prop, ids, [made.id]);
      return { made, rows };
    });
    refreshRoute();
    return { row: { id: out.made.id, title: out.made.title }, rows: await onlyViewable(user, out.rows) };
  }, false);
}

/**
 * Impact preview for switching "Allow several" off (TB-5 logic 10, TB-13 `single_link`): how many rows hold more than
 * one link in this relation column (`side` "this"), or in its paired column on the other table ("other").
 */
export async function relationShrinkImpact(propId: string, side: "this" | "other" = "this") {
  const user = await getCurrentUser();
  const [prop] = await db.select().from(databaseProps).where(eq(databaseProps.id, uuid.parse(propId)));
  if (!prop || prop.type !== "relation") return 0;
  await requirePage(user, prop.databasePageId, "view");
  const id = side === "this" ? prop.id : (prop.config as PropConfig)?.relation?.pairedPropId;
  if (!id || (await hiddenPropIds(user, prop.databasePageId)).has(prop.id)) return 0; // 7.6 AC-25
  const rows = await db.execute<{ n: string }>(sql`select count(*) as n from (select 1 from row_links l join pages p on p.id = l.to_row_id and p.deleted_at is null where l.prop_id = ${id} group by l.from_row_id having count(*) > 1) x`);
  return Number([...rows][0]?.n ?? 0);
}

/** Lists tables in the workspace that the viewer can open, for PropEditor's relation target picker. */
export async function listLinkableDatabases() {
  const user = await getCurrentUser();
  return listViewableDatabases(user);
}

/** Reads a related table's properties for PropEditor's Rollup target picker. */
export async function getTargetDatabaseProps(targetDatabaseId: string) {
  const user = await getCurrentUser();
  const id = uuid.parse(targetDatabaseId);
  await requirePage(user, id, "view");
  return getVisibleProps(user, id); // 7.6 AC-25: a column hidden from this person isn't offered as a rollup target
}

/**
 * L1: the "a" side carries `marker` in its relation config (parentItem / blockedBy), so views find it by marker
 * and type, not by name. A table that already has the pair (by marker, or by name from before the marker) keeps it.
 */
async function createSelfRelationPair(databaseId: string, aName: string, bName: string, aLimit: 1 | null, bLimit: 1 | null, marker: "parentItem" | "blockedBy") {
  return run(async () => {
    const user = await getCurrentUser();
    const dbPage = await requirePage(user, uuid.parse(databaseId), "edit");
    if (dbPage.kind !== "database") throw new AppError("VALIDATION", "That page isn't a table.");
    requireUnlockedSchema(dbPage);
    return changeColumns([dbPage.id], user.workspaceId, async (tx) => {
      const existing = await tx
        .select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, config: databaseProps.config, position: databaseProps.position })
        .from(databaseProps)
        .where(eq(databaseProps.databasePageId, dbPage.id))
        .orderBy(sql`${databaseProps.position} collate "C"`);
      const selfRel = existing.filter((p) => p.type === "relation" && (p.config as PropConfig)?.relation?.databaseId === dbPage.id);
      const already = selfRel.find((p) => (p.config as PropConfig).relation?.[marker]) ?? selfRel.find((p) => p.name.toLowerCase() === aName.toLowerCase() && (p.config as PropConfig).relation?.limit === aLimit);
      if (already) return already.id;
      await requireColumnRoom(tx, dbPage.id, 2);
      const aId = crypto.randomUUID();
      const bId = crypto.randomUUID();
      const posA = generateKeyBetween(existing.at(-1)?.position ?? null, null);
      const posB = generateKeyBetween(posA, null);
      await tx.insert(databaseProps).values([
        { id: aId, databasePageId: dbPage.id, name: aName, type: "relation", options: [], config: { relation: { databaseId: dbPage.id, pairedPropId: bId, limit: aLimit, [marker]: true } }, position: posA },
        { id: bId, databasePageId: dbPage.id, name: bName, type: "relation", options: [], config: { relation: { databaseId: dbPage.id, pairedPropId: aId, limit: bLimit } }, position: posB },
      ]);
      return aId;
    });
  });
}

/** Enables sub-items on a table by adding the paired "Parent item" ↔ "Sub-items" self-relation (§3.6). */
export async function enableSubItems(databaseId: string) {
  return createSelfRelationPair(databaseId, "Parent item", "Sub-items", 1, null, "parentItem");
}

/** Enables dependencies on a table by adding the paired "Blocked by" ↔ "Blocking" self-relation (§3.6). */
export async function enableDependencies(databaseId: string) {
  return createSelfRelationPair(databaseId, "Blocked by", "Blocking", null, null, "blockedBy");
}
