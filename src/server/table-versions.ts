/*
 * Table history (7.2): a version is the table's columns, saved views, rows (cells, order, trashed state) and relation links
 * at a moment. Taken by the server with full data, so row privacy is not applied to the snapshot; the preview shows only
 * counts and column names, and Restore needs edit access to the table. Automatic versions follow the page cadence (at most
 * one per 5 minutes, taken by the first write after the gap; tableNotify calls autoSnapshot) plus a manual "Save version".
 * Restore first saves the current state, so it can be undone from history.
 * ponytail: row bodies (the row page's text) are not in a snapshot, and a restored hard-deleted row comes back without its
 * body; two-way relation partners in other tables are not re-synced. Add when someone needs them.
 */
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { readWorkspaceSettings } from "@/lib/appearance";
import type { db as Db } from "./db";
import { schema } from "./db";

const { pages, databaseProps, databaseViews, rowLinks, tableVersions, workspaces } = schema;
type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0] | typeof Db;

export const AUTO_EVERY_MS = 5 * 60_000;

export type TableSnapshot = {
  v: 1;
  props: (typeof databaseProps.$inferSelect)[];
  views: (typeof databaseViews.$inferSelect)[];
  rows: Pick<typeof pages.$inferSelect, "id" | "title" | "props" | "computed" | "position" | "rowNumber" | "iconEmoji" | "createdBy" | "createdAt" | "deletedAt" | "deletedBy" | "trashRootId">[];
  links: { propId: string; fromRowId: string; toRowId: string; position: string; createdBy: string }[];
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
export async function saveVersion(tx: Tx, table: { id: string; workspaceId: string }, by: string | null, o: { auto: boolean; label?: string | null }) {
  const snapshot = await takeSnapshot(tx, table.id);
  const [v] = await tx.insert(tableVersions).values({ databasePageId: table.id, snapshot: snapshot as never, label: o.label ?? null, auto: o.auto, createdBy: by }).returning({ id: tableVersions.id });
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, table.workspaceId));
  const days = Number(readWorkspaceSettings(ws?.settings)["workspace.historyDays"] ?? 0);
  if (days > 0) await tx.delete(tableVersions).where(and(eq(tableVersions.databasePageId, table.id), sql`${tableVersions.createdAt} < now() - make_interval(days => ${days}::int)`));
  return v.id;
}

/** Called at the end of every table write: a version if the last one is 5 minutes old (the page cadence). A failure never blocks the write. */
export async function autoSnapshot(tx: Tx, tableId: string) {
  try {
    const [t] = await tx.select({ workspaceId: pages.workspaceId, kind: pages.kind, by: pages.lastEditedBy }).from(pages).where(eq(pages.id, tableId));
    if (!t || t.kind !== "database") return;
    const [last] = await tx.select({ at: sql<Date | null>`max(${tableVersions.createdAt})` }).from(tableVersions).where(eq(tableVersions.databasePageId, tableId));
    if (last?.at && Date.now() - new Date(last.at).getTime() < AUTO_EVERY_MS) return;
    await tx.transaction(async (sp) => saveVersion(sp, { id: tableId, workspaceId: t.workspaceId }, t.by, { auto: true })); // a savepoint inside a transaction
  } catch (e) {
    console.error("[table-versions]", e);
  }
}

const day = (d: unknown) => (d ? new Date(d as string) : null);

/** Puts the table back to a snapshot, in the caller's transaction. Saves the current state first and returns that version's id. */
export async function restoreSnapshot(tx: Tx, table: { id: string; workspaceId: string; teamspaceId: string | null; ownerId: string | null }, snap: TableSnapshot, by: { id: string }) {
  const before = await saveVersion(tx, table, by.id, { auto: false, label: "Before restore" });
  const now = new Date();

  // Columns: those made since go (their cell values and links with them), the rest are put back as they were.
  const propIds = snap.props.map((p) => p.id);
  await tx.delete(databaseProps).where(and(eq(databaseProps.databasePageId, table.id), propIds.length ? notInArray(databaseProps.id, propIds) : undefined));
  for (const p of snap.props) {
    const v = { name: p.name, type: p.type, options: p.options, position: p.position, config: p.config, description: p.description };
    await tx.insert(databaseProps).values({ id: p.id, databasePageId: table.id, createdAt: day(p.createdAt)!, ...v }).onConflictDoUpdate({ target: databaseProps.id, set: v });
  }

  // Saved views (shared, on the table's own page). Linked and personal views are left as they are.
  const viewIds = snap.views.map((v) => v.id);
  await tx.delete(databaseViews).where(and(eq(databaseViews.databasePageId, table.id), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId), viewIds.length ? notInArray(databaseViews.id, viewIds) : undefined));
  for (const v of snap.views) {
    const set = { name: v.name, spec: v.spec, position: v.position, updatedAt: now };
    await tx.insert(databaseViews).values({ id: v.id, databasePageId: table.id, hostPageId: null, ownerId: null, createdBy: v.createdBy, createdAt: day(v.createdAt)!, ...set }).onConflictDoUpdate({ target: databaseViews.id, set });
  }

  // Rows made after the snapshot go to Trash (nothing is hard-deleted); the rest take their old cells, order and trashed state back.
  const keep = snap.rows.map((r) => r.id);
  await tx
    .update(pages)
    .set({ deletedAt: now, deletedBy: by.id, trashRootId: sql`${pages.id}` })
    .where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt), keep.length ? notInArray(pages.id, keep) : undefined));
  for (const r of snap.rows) {
    const set = { title: r.title, props: r.props, computed: r.computed, position: r.position, iconEmoji: r.iconEmoji, deletedAt: day(r.deletedAt), deletedBy: r.deletedBy, trashRootId: r.trashRootId, lastEditedBy: by.id, lastEditedAt: now, updatedAt: now };
    await tx
      .insert(pages)
      .values({ id: r.id, workspaceId: table.workspaceId, teamspaceId: table.teamspaceId, ownerId: table.ownerId, parentId: table.id, rowNumber: r.rowNumber, createdBy: r.createdBy, createdAt: day(r.createdAt)!, ...set })
      .onConflictDoUpdate({ target: pages.id, set });
  }

  // Links of this table's relation columns, for rows that still exist.
  if (propIds.length) {
    await tx.delete(rowLinks).where(inArray(rowLinks.propId, propIds));
    const ends = [...new Set(snap.links.flatMap((l) => [l.fromRowId, l.toRowId]))];
    const alive = new Set(ends.length ? (await tx.select({ id: pages.id }).from(pages).where(inArray(pages.id, ends))).map((r) => r.id) : []);
    const ok = snap.links.filter((l) => alive.has(l.fromRowId) && alive.has(l.toRowId));
    if (ok.length) await tx.insert(rowLinks).values(ok).onConflictDoNothing();
  }

  await tx.update(pages).set({ lastEditedBy: by.id, lastEditedAt: now, updatedAt: now }).where(eq(pages.id, table.id));
  await (await import("./table-engine")).recompute(tx, table, null); // dynamic: table-engine calls autoSnapshot, so no import cycle
  return before;
}
