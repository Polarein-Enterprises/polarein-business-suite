"use server";
/* Table history (7.2): list, save, preview and restore versions of a table. Edit access to the table is needed for all of them. */
import { desc, eq, inArray, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db, schema } from "./db";
import type { PropConfig } from "@/lib/props/types";
import { AppError, requirePage, requireUnlockedSchema } from "./pages";
import { audienceOf, hiddenPropIds } from "./hidden-props";
import { keepTitlesSafe } from "./prop-access";
import { getCurrentUser, type CurrentUser } from "./session";
import { loadProps, lockRows, recompute, tableNotify } from "./table-engine";
import { requireColumnRoom } from "./table-limits";
import { changeColumns, settleTable } from "./table-work";
import { restoreSnapshot, saveVersion, summarize, type TableSnapshot } from "./table-versions";

const { tableVersions, databaseProps, users } = schema;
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
    const { user, page } = await requireTable(tableId);
    const audience = audienceOf(user.role);
    const hidden = (await hiddenPropIds(user, page.id)).size > 0;
    // Names of columns: not told to someone the version holds a hidden one from.
    const secret = audience ? sql<boolean>`jsonb_path_exists(${tableVersions.snapshot}, '$.props[*].hiddenFrom[*] ? (@ == $a)', ${JSON.stringify({ a: audience })}::jsonb)` : sql<boolean>`false`;
    const rows = await db.select({ secret,  id: tableVersions.id, at: tableVersions.createdAt, field: sql<string | null>`${tableVersions.snapshot} -> 'field' ->> 'name'`, label: tableVersions.label, auto: tableVersions.auto, by: tableVersions.createdBy }).from(tableVersions).where(eq(tableVersions.databasePageId, page.id)).orderBy(desc(tableVersions.createdAt)).limit(200);
    const ids = [...new Set(rows.flatMap((r) => (r.by ? [r.by] : [])))];
    const names = new Map(ids.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
    return rows.map((r) => ({ id: r.id, at: r.at.toISOString(), label: hidden || r.secret ? null : r.label, field: hidden || r.secret ? null : r.field, auto: r.auto, by: r.by ? (names.get(r.by) ?? "Someone") : null }));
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
    await settleTable(page.id);
    return saveVersion(db, page, user.id, { auto: false, label: z.string().trim().max(80).optional().parse(label) || null });
  }, false);
}

async function requireVersion(versionId: string) {
  await getCurrentUser(); // before the first query: it says whose versions the request may see (7.8 GP-1)
  const [version] = await db.select().from(tableVersions).where(eq(tableVersions.id, uuid.parse(versionId)));
  if (!version) throw new AppError("NOT_FOUND", "That version no longer exists.");
  const t = await requireTable(version.databasePageId);
  // 7.6 AC-25: a version holds every column and value, so with hidden fields only owners and admins open or restore one.
  // A column deleted since is still in the version, with who it was hidden from.
  const audience = audienceOf(t.user.role);
  const held = audience && (version.snapshot as unknown as TableSnapshot).props.some((p) => p.hiddenFrom?.includes(audience));
  if (held || (await hiddenPropIds(t.user, t.page.id)).size) throw new AppError("FORBIDDEN", "Only owners and admins can open this table's versions while it has hidden fields.");
  return { ...t, version };
}

/** Rolls the table back to a version. The current state is saved first (labelled "Before restore"), so this can be undone from history. */
/** 7.6 AC-25: a version writes every column's values back, so nobody with a column hidden from them may restore it. */
async function refuseHiddenRestore(user: CurrentUser, tableId: string, props: TableSnapshot["props"]) {
  const audience = audienceOf(user.role);
  if (audience && (props.some((p) => p.hiddenFrom?.includes(audience)) || (await hiddenPropIds(user, tableId)).size))
    throw new AppError("FORBIDDEN", "Some fields are hidden from you, so ask an owner or admin to restore this.");
}

export async function restoreTableVersion(versionId: string) {
  return run(async () => {
    const { user, page, version } = await requireVersion(versionId);
    if (page.pageOptions?.dbLocked) throw new AppError("CONFLICT", "This table is locked. Unlock it to restore a version.");
    await refuseHiddenRestore(user, page.id, (version.snapshot as unknown as TableSnapshot).props);
    let left = 0;
    await changeColumns([page.id], user.workspaceId, async (tx) => {
      await lockRows(tx, user.workspaceId);
      // A version's title template can name a column hidden since.
      ({ left } = await keepTitlesSafe(tx, user.workspaceId, () => restoreSnapshot(tx, page, version.snapshot as unknown as TableSnapshot, user)));
    }, { discardStuck: true }); // a version from before a change that wouldn't finish is the way out of it
    return { left };
  });
}

/**
 * TB-2 logic 14: brings back the one column a "Before deleting / changing" version was taken for, with its values, and
 * leaves everything else as it is now. A column that still exists (it was retyped) comes back beside it as
 * "<name> (before change)".
 */
export async function restoreDeletedField(versionId: string) {
  return run(async () => {
    const { user, page, version } = await requireVersion(versionId);
    requireUnlockedSchema(page);
    const snap = version.snapshot as unknown as TableSnapshot;
    const old = snap.props.find((p) => p.id === snap.field?.id);
    if (!old || old.type === "relation" || old.type === "title") throw new AppError("VALIDATION", "That version doesn't hold a single field. Restore the whole version instead.");
    await refuseHiddenRestore(user, page.id, [old]);
    await changeColumns([page.id], user.workspaceId, async (tx) => {
      await lockRows(tx, user.workspaceId);
      const now = await loadProps(tx, page.id);
      const there = now.find((p) => p.id === old.id);
      const taken = new Set(now.map((p) => p.name));
      const base = there ? `${old.name} (before change)` : old.name;
      let name = base;
      for (let i = 2; taken.has(name); i++) name = `${base} ${i}`;
      if (there && there.type === old.type) throw new AppError("CONFLICT", "That field is already there.");
      if (now.some((p) => p.name === `${old.name} (before change)`) && there) throw new AppError("CONFLICT", "That field is already there.");
      await requireColumnRoom(tx, page.id);
      const id = there ? crypto.randomUUID() : old.id;
      const last = now.length ? (await tx.select({ p: databaseProps.position }).from(databaseProps).where(eq(databaseProps.databasePageId, page.id)).orderBy(sql`${databaseProps.position} collate "C" desc`).limit(1))[0]?.p : null;
      await tx.insert(databaseProps).values({ id, databasePageId: page.id, name, type: old.type, options: old.options, config: old.config, description: old.description, hiddenFrom: old.hiddenFrom ?? [], position: generateKeyBetween(last ?? null, null) });
      const cells = new Map<string, unknown>(snap.rows.map((r) => [r.id, r.props?.[old.id]]));
      for (const [row, value] of Object.entries(snap.late ?? {})) cells.set(row, value);
      const values = [...cells].flatMap(([row, value]) => (value === undefined || value === null ? [] : [{ row, value }]));
      for (let i = 0; i < values.length; i += 1000) {
        const list = sql.join(values.slice(i, i + 1000).map((v) => sql`(${v.row}::uuid, ${JSON.stringify(v.value)}::jsonb)`), sql`, `);
        await tx.execute(sql`update pages set props = coalesce(props, '{}'::jsonb) || jsonb_build_object(${id}::text, v.value) from (values ${list}) as v(id, value) where pages.id = v.id and pages.parent_id = ${page.id}`);
      }
      // Formulas and rollups that lost it work again.
      if (!there) {
        const readers = await tx.select({ id: databaseProps.id, tableId: databaseProps.databasePageId, config: databaseProps.config }).from(databaseProps).where(sql`${databaseProps.type} in ('formula', 'rollup') and ${databaseProps.config}::text like ${`%${old.id}%`}`);
        for (const r of readers) {
          const config = structuredClone(r.config) as PropConfig;
          if (config.formula?.error?.includes(`{${old.name}} was deleted`)) config.formula.error = null;
          if (config.rollup?.gone) delete config.rollup.gone[old.id];
          await tx.update(databaseProps).set({ config }).where(eq(databaseProps.id, r.id));
          if (r.tableId !== page.id) await recompute(tx, { id: r.tableId, workspaceId: user.workspaceId }, null, [r.id]);
        }
      }
      await recompute(tx, page, null);
      await tableNotify(tx, page.id);
    });
  });
}
