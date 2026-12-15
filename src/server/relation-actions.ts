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
import { getProps } from "./databases";
import { AppError, requirePage, requireUnlockedSchema } from "./pages";
import { listViewableDatabases, onlyViewable, searchLinkableRows, setRowLinks, viewableRowIds } from "./relations";
import { getCurrentUser } from "./session";

const { databaseProps, pages } = schema;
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
export async function setRelationLinks(rowId: string, propId: string, targetRowIds: string[]) {
  return run(async () => {
    const user = await getCurrentUser();
    const rId = uuid.parse(rowId);
    const pId = uuid.parse(propId);
    const targets = z.array(uuid).max(500).parse(targetRowIds);
    const [prop] = await db.select().from(databaseProps).where(eq(databaseProps.id, pId));
    if (!prop || prop.type !== "relation") throw new AppError("NOT_FOUND", "That relation column no longer exists.");
    const database = await requirePage(user, prop.databasePageId, "edit");
    if (database.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
    const [row] = await db.select({ id: pages.id, parentId: pages.parentId }).from(pages).where(and(eq(pages.id, rId), eq(pages.parentId, database.id)));
    if (!row || !row.parentId) throw new AppError("VALIDATION", "That row isn't in this table.");
    const rows = await db.transaction((tx) => setRowLinks(tx, user, { id: row.id, parentId: row.parentId! }, prop as unknown as Prop, targets));
    refreshRoute();
    return { rows: await onlyViewable(user, rows) };
  }, false);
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
          const out = [];
          for (const o of ok) out.push(...(await setRowLinks(tx, user, { id: o.rowId, parentId: database.id }, o.prop, o.ids)));
          return out;
        })
      : [];
    if (ok.length) refreshRoute();
    return { rows: await onlyViewable(user, rows), rejected: rejected.map(({ rowId, propId, error }) => ({ rowId, propId, error })) };
  }, false);
}

/** Searches rows in a related table that the viewer can open. */
export async function searchRelationTargets(targetDatabaseId: string, query = "") {
  const user = await getCurrentUser();
  return searchLinkableRows(user, uuid.parse(targetDatabaseId), z.string().max(200).parse(query));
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
  return getProps(id);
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
    return db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, config: databaseProps.config, position: databaseProps.position })
        .from(databaseProps)
        .where(eq(databaseProps.databasePageId, dbPage.id))
        .orderBy(sql`${databaseProps.position} collate "C"`);
      const selfRel = existing.filter((p) => p.type === "relation" && (p.config as PropConfig)?.relation?.databaseId === dbPage.id);
      const already = selfRel.find((p) => (p.config as PropConfig).relation?.[marker]) ?? selfRel.find((p) => p.name.toLowerCase() === aName.toLowerCase() && (p.config as PropConfig).relation?.limit === aLimit);
      if (already) return already.id;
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
