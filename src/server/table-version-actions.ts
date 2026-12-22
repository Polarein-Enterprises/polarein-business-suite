"use server";
/* Table history (7.2): list, save, preview and restore versions of a table. Edit access to the table is needed for all of them. */
import { desc, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db, schema } from "./db";
import { AppError, requirePage } from "./pages";
import { hiddenPropIds } from "./hidden-props";
import { getCurrentUser } from "./session";
import { restoreSnapshot, saveVersion, summarize, type TableSnapshot } from "./table-versions";

const { tableVersions, users } = schema;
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

async function requireTable(tableId: string) {
  const user = await getCurrentUser();
  const page = await requirePage(user, uuid.parse(tableId));
  if (page.kind !== "database") throw new AppError("VALIDATION", "That page isn't a table.");
  if (page.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash first.");
  return { user, page };
}

/** Versions newest first, with who saved them. */
export async function listTableVersions(tableId: string) {
  return run(async () => {
    const { page } = await requireTable(tableId);
    const rows = await db.select({ id: tableVersions.id, at: tableVersions.createdAt, label: tableVersions.label, auto: tableVersions.auto, by: tableVersions.createdBy }).from(tableVersions).where(eq(tableVersions.databasePageId, page.id)).orderBy(desc(tableVersions.createdAt)).limit(200);
    const ids = [...new Set(rows.flatMap((r) => (r.by ? [r.by] : [])))];
    const names = new Map(ids.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
    return rows.map((r) => ({ id: r.id, at: r.at.toISOString(), label: r.label, auto: r.auto, by: r.by ? (names.get(r.by) ?? "Someone") : null }));
  }, false);
}

/** What a version holds: row count, columns, views. Not the cell values. */
export async function previewTableVersion(versionId: string) {
  return run(async () => {
    const { version } = await requireVersion(versionId);
    return summarize(version.snapshot as unknown as TableSnapshot);
  }, false);
}

export async function saveTableVersion(tableId: string, label?: string) {
  return run(async () => {
    const { user, page } = await requireTable(tableId);
    return saveVersion(db, page, user.id, { auto: false, label: z.string().trim().max(80).optional().parse(label) || null });
  }, false);
}

async function requireVersion(versionId: string) {
  await getCurrentUser(); // before the first query: it says whose versions the request may see (7.8 GP-1)
  const [version] = await db.select().from(tableVersions).where(eq(tableVersions.id, uuid.parse(versionId)));
  if (!version) throw new AppError("NOT_FOUND", "That version no longer exists.");
  const t = await requireTable(version.databasePageId);
  // 7.6 AC-25: a version holds every column and value, so with hidden fields only owners and admins open or restore one.
  if ((await hiddenPropIds(t.user, t.page.id)).size) throw new AppError("FORBIDDEN", "Only owners and admins can open this table's versions while it has hidden fields.");
  return { ...t, version };
}

/** Rolls the table back to a version. The current state is saved first (labelled "Before restore"), so this can be undone from history. */
export async function restoreTableVersion(versionId: string) {
  return run(async () => {
    const { user, page, version } = await requireVersion(versionId);
    if (page.pageOptions?.dbLocked) throw new AppError("CONFLICT", "This table is locked. Unlock it to restore a version.");
    await db.transaction((tx) => restoreSnapshot(tx, page, version.snapshot as unknown as TableSnapshot, user));
  });
}
