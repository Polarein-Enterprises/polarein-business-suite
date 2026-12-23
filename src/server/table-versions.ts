/*
 * Table history (7.2): a version is the table's columns, saved views, rows (cells, order, trashed state) and relation links
 * at a moment. Taken by the server with full data, so row privacy is not applied to the snapshot; the preview shows only
 * counts and column names, and Restore needs edit access to the table. Automatic versions follow the page cadence (at most
 * one per 5 minutes, taken by the first write after the gap; tableNotify calls autoSnapshot) plus a manual "Save version".
 * Restore first saves the current state, so it can be undone from history.
 * ponytail: row bodies (the row page's text) are not in a snapshot, and a restored hard-deleted row comes back without its
 * body; two-way relation partners in other tables are not re-synced. Add when someone needs them.
 */
import { keepHidden } from "./hidden-props";
import { and, eq, inArray, isNull, notInArray, sql, ne, or } from "drizzle-orm";
import { readWorkspaceSettings } from "@/lib/appearance";
import { AppError } from "./app-error";
import { afterCommit, db, schema } from "./db";
import { giveBackToRows } from "./file-rows";
import { homeUnder } from "./page-tree";

import { keepFilterType } from "./filter-types";

const { pages, databaseProps, databaseViews, rowLinks, tableVersions, workspaces } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

export const AUTO_EVERY_MS = 5 * 60_000;

export type TableSnapshot = {
  v: 1;
  props: (typeof databaseProps.$inferSelect)[];
  views: (typeof databaseViews.$inferSelect)[];
  rows: Pick<typeof pages.$inferSelect, "id" | "title" | "props" | "computed" | "position" | "rowNumber" | "iconEmoji" | "createdBy" | "createdAt" | "deletedAt" | "deletedBy" | "trashRootId">[];
  links: { propId: string; fromRowId: string; toRowId: string; position: string; createdBy: string }[];
  /** A version taken just before one column was deleted or retyped: that column can be brought back on its own. */
  field?: { id: string; name: string };
  /** That column's cells saved while the version was being read, by row id (see addLateCells). */
  late?: Record<string, unknown>;
};

/** Rows with no Trash flag, the number the preview shows. */
export const summarize = (s: TableSnapshot) => ({ rows: s.rows.filter((r) => !r.deletedAt).length, trashed: s.rows.filter((r) => r.deletedAt).length, columns: s.props.map((p) => p.name), views: s.views.length });

export async function takeSnapshot(tx: Tx, tableId: string): Promise<TableSnapshot> {
  const [props, views, rows, links] = await Promise.all([
    tx.select().from(databaseProps).where(eq(databaseProps.databasePageId, tableId)),
    tx.select().from(databaseViews).where(and(eq(databaseViews.databasePageId, tableId), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId))),
    tx
      .select({ id: pages.id, title: pages.title, props: pages.props, computed: pages.computed, position: pages.position, rowNumber: pages.rowNumber, iconEmoji: pages.iconEmoji, createdBy: pages.createdBy, createdAt: pages.createdAt, deletedAt: pages.deletedAt, deletedBy: pages.deletedBy, trashRootId: pages.trashRootId })
      .from(pages)
      .where(eq(pages.parentId, tableId)),
    tx
      .select({ propId: rowLinks.propId, fromRowId: rowLinks.fromRowId, toRowId: rowLinks.toRowId, position: rowLinks.position, createdBy: rowLinks.createdBy })
      .from(rowLinks)
      .innerJoin(databaseProps, eq(databaseProps.id, rowLinks.propId))
      .where(eq(databaseProps.databasePageId, tableId)),
  ]);
  return { v: 1, props, views, rows, links };
}

/** Saves a version. Old ones go by the workspace's "Page history" retention (0 keeps all). */
export async function saveVersion(tx: Tx, table: { id: string; workspaceId: string }, by: string | null, o: { auto: boolean; label?: string | null; field?: { id: string; name: string } }) {
  // A version of values half converted would bring them back for good (table-work.ts): settle first.
  const [busy] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.id, table.id), sql`${pages.pageOptions} ? 'pending'`));
  if (busy) throw new AppError("CONFLICT", "An earlier change to this table is still being applied. Try again in a moment.");
  const snapshot = { ...(await takeSnapshot(tx, table.id)), field: o.field };
  const [v] = await tx.insert(tableVersions).values({ databasePageId: table.id, snapshot: snapshot as never, label: o.label ?? null, auto: o.auto, createdBy: by }).returning({ id: tableVersions.id });
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, table.workspaceId));
  const days = Number(readWorkspaceSettings(ws?.settings)["workspace.historyDays"] ?? 0);
  if (days > 0) await tx.delete(tableVersions).where(and(eq(tableVersions.databasePageId, table.id), sql`${tableVersions.createdAt} < now() - make_interval(days => ${days}::int)`));
  return v.id;
}

/**
 * A version of a big table is read before the change takes the row lock. Call this under the lock: cells of `propId`
 * saved in between are added to the version (`late`, by row), so nothing typed meanwhile is lost with the column.
 */
export async function addLateCells(tx: Tx, versionId: string, tableId: string, propId: string) {
  await tx.execute(sql`
    with was as materialized (
      select r->>'id' as id, r->'props'->${propId}::text as v from table_versions t, jsonb_array_elements(t.snapshot->'rows') r where t.id = ${versionId}
    ), late as (
      select jsonb_object_agg(p.id, p.props->${propId}::text) as cells from pages p left join was on was.id = p.id::text
      where p.parent_id = ${tableId} and coalesce(p.props->${propId}::text, 'null') is distinct from coalesce(was.v, 'null')
    )
    update table_versions set snapshot = jsonb_set(snapshot, '{late}', coalesce(late.cells, '{}'::jsonb)) from late where id = ${versionId} and late.cells is not null`);
}

/** A version's rows with the cells saved while it was being read. */
export function snapshotRows(snap: TableSnapshot): TableSnapshot["rows"] {
  const late = Object.entries(snap.late ?? {});
  if (!late.length || !snap.field) return snap.rows;
  const id = snap.field.id;
  const cells = new Map(late);
  return snap.rows.map((r) => (cells.has(r.id) ? { ...r, props: { ...r.props, [id]: cells.get(r.id) } } : r));
}

/** Tables whose automatic version is being taken, so two writes don't both take it. */
const taking = new Set<string>();

/**
 * Called at the end of every table write: a version if the last one is 5 minutes old (the page cadence). It is taken after
 * the write has committed, so nobody waits on the row lock while a big table is read. A failure never blocks the write.
 */
export async function autoSnapshot(_tx: Tx, tableId: string) {
  await afterCommit(async () => {
    if (taking.has(tableId)) return;
    taking.add(tableId);
    try {
      const [t] = await db.select({ workspaceId: pages.workspaceId, kind: pages.kind, by: pages.lastEditedBy, busy: sql<boolean>`${pages.pageOptions} ? 'pending'` }).from(pages).where(eq(pages.id, tableId));
      if (!t || t.kind !== "database" || t.busy) return; // unfinished work: the next write takes it
      const [last] = await db.select({ at: sql<Date | null>`max(${tableVersions.createdAt})` }).from(tableVersions).where(eq(tableVersions.databasePageId, tableId));
      if (last?.at && Date.now() - new Date(last.at).getTime() < AUTO_EVERY_MS) return;
      const take = () => db.transaction((tx) => saveVersion(tx, { id: tableId, workspaceId: t.workspaceId }, t.by, { auto: true }), { isolationLevel: "repeatable read" });
      // Pruning old versions can collide with another writer doing the same: once more is enough.
      await take().catch((e) => ((e?.cause?.code ?? e?.code) === "40001" ? take() : Promise.reject(e)));
    } catch (e) {
      console.error("[table-versions]", e);
    } finally {
      taking.delete(tableId);
    }
  });
}

const day = (d: unknown) => (d ? new Date(d as string) : null);

/** Puts the table back to a snapshot, in the caller's transaction. Saves the current state first and returns that version's id (`before`). */
export async function restoreSnapshot(tx: Tx, table: { id: string; workspaceId: string; teamspaceId: string | null; ownerId: string | null }, snap: TableSnapshot, by: { id: string }) {
  const before = await saveVersion(tx, table, by.id, { auto: false, label: "Before restore" });
  const now = new Date();
  // TB-1: a table holds at most 50,000 rows, also after going back to an older state.
  if (snap.rows.filter((r) => !r.deletedAt).length > (await import("./table-engine")).MAX_ROWS) throw new AppError("LIMIT", "That version has more rows than a table can hold.");

  // Columns: those made since go (their cell values and links with them), the rest are put back as they were.
  const propIds = snap.props.map((p) => p.id);
  const since = and(eq(databaseProps.databasePageId, table.id), propIds.length ? notInArray(databaseProps.id, propIds) : undefined);
  await keepHidden(tx, table.workspaceId, (await tx.select({ id: databaseProps.id }).from(databaseProps).where(since)).map((p) => p.id));
  await tx.delete(databaseProps).where(since);
  const live = new Map((await tx.select({ id: databaseProps.id, type: databaseProps.type }).from(databaseProps).where(eq(databaseProps.databasePageId, table.id))).map((p) => [p.id, p.type]));
  for (const p of snap.props) {
    const from = live.get(p.id);
    if (from) await keepFilterType(tx, table.id, p.id, from, p.type);
    const v = { name: p.name, type: p.type, options: p.options, position: p.position, config: p.config, description: p.description };
    await tx.insert(databaseProps).values({ id: p.id, databasePageId: table.id, createdAt: day(p.createdAt)!, hiddenFrom: p.hiddenFrom ?? [], ...v }).onConflictDoUpdate({ target: databaseProps.id, set: v });
  }

  // Saved views (shared, on the table's own page). Linked and personal views are left as they are.
  const viewIds = snap.views.map((v) => v.id);
  await tx.delete(databaseViews).where(and(eq(databaseViews.databasePageId, table.id), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId), viewIds.length ? notInArray(databaseViews.id, viewIds) : undefined));
  for (const v of snap.views) {
    const set = { name: v.name, spec: v.spec, position: v.position, updatedAt: now };
    await tx.insert(databaseViews).values({ id: v.id, databasePageId: table.id, hostPageId: null, ownerId: null, createdBy: v.createdBy, createdAt: day(v.createdAt)!, ...set }).onConflictDoUpdate({ target: databaseViews.id, set });
  }

  // Rows that have since been moved out of this table (to another table, or onto a page the person restoring may not
  // be able to open) stay as they are: no cells, title, files or links of theirs are written. Locked, so a move can't
  // land between this read and the writes below.
  const snapped = snap.rows.map((r) => r.id);
  const elsewhere = new Set(
    snapped.length ? (await tx.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, snapped), or(isNull(pages.parentId), ne(pages.parentId, table.id)))).for("update")).map((r) => r.id) : [],
  );

  // Rows made after the snapshot go to Trash (nothing is hard-deleted); the rest take their old cells, order and trashed state back.
  const keep = snap.rows.map((r) => r.id);
  const home = await homeUnder(tx, table.id);
  await tx
    .update(pages)
    .set({ deletedAt: now, deletedBy: by.id, trashRootId: sql`${pages.id}` })
    .where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt), keep.length ? notInArray(pages.id, keep) : undefined));
  const there = new Set(snapped.length ? (await tx.select({ id: pages.id }).from(pages).where(inArray(pages.id, snapped))).map((r) => r.id) : []);
  for (const r of snapshotRows(snap)) {
    if (elsewhere.has(r.id)) continue;
    const set = { title: r.title, props: r.props, computed: r.computed, position: r.position, iconEmoji: r.iconEmoji, deletedAt: day(r.deletedAt), deletedBy: r.deletedBy, trashRootId: r.trashRootId, lastEditedBy: by.id, lastEditedAt: now, updatedAt: now };
    await tx
      .insert(pages)
      .values({ id: r.id, workspaceId: table.workspaceId, ...home, parentId: table.id, rowNumber: r.rowNumber, createdBy: r.createdBy, createdAt: day(r.createdAt)!, ...set })
      .onConflictDoUpdate({ target: pages.id, set });
  }

  // Rows created again get back the files their restored cells show (file-rows.ts).
  await giveBackToRows(tx, table.workspaceId, snapshotRows(snap).filter((r) => !there.has(r.id)));

  // Links of this table's relation columns, for rows that still exist. A link from or to a row that lives elsewhere now
  // is left as it is.
  if (propIds.length) {
    const away = [...elsewhere];
    const untouched = away.length ? [notInArray(rowLinks.fromRowId, away), notInArray(rowLinks.toRowId, away)] : [];
    await tx.delete(rowLinks).where(and(inArray(rowLinks.propId, propIds), ...untouched));
    const ends = [...new Set(snap.links.flatMap((l) => [l.fromRowId, l.toRowId]))];
    const alive = new Set(ends.length ? (await tx.select({ id: pages.id }).from(pages).where(inArray(pages.id, ends))).map((r) => r.id) : []);
    // A one-row relation that still holds its link to a row that moved takes no second one.
    const single = new Set(snap.props.filter((p) => (p.config as { relation?: { limit?: number | null } } | null)?.relation?.limit === 1).map((p) => p.id));
    const full = new Set(away.length ? (await tx.select({ prop: rowLinks.propId, from: rowLinks.fromRowId }).from(rowLinks).where(inArray(rowLinks.propId, propIds))).filter((l) => single.has(l.prop)).map((l) => `${l.prop}:${l.from}`) : []);
    const ok = snap.links.filter((l) => alive.has(l.fromRowId) && alive.has(l.toRowId) && !elsewhere.has(l.fromRowId) && !elsewhere.has(l.toRowId) && !full.has(`${l.propId}:${l.fromRowId}`));
    if (ok.length) await tx.insert(rowLinks).values(ok).onConflictDoNothing();
  }

  await tx.update(pages).set({ lastEditedBy: by.id, lastEditedAt: now, updatedAt: now }).where(eq(pages.id, table.id));
  await (await import("./table-engine")).recompute(tx, table, null); // dynamic: table-engine calls autoSnapshot, so no import cycle
  /** `left`: rows of the version that now live elsewhere and were not touched. */
  return { before, left: elsewhere.size };
}
