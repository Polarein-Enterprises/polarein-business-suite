import "server-only";
/*
 * 7.2 relations & rollups (TB-5, TB-6, workspace-plan §3.6, package 3C):
 * - Relation links live only in `row_links`, never in `pages.props`.
 * - Reads attach `{ id, title, restricted? }[]` in memory onto `row.props[propId]`, enforcing viewer access
 *   across teamspaces (inaccessible linked rows render as "Restricted row").
 * - Writes write both sides of a two-way relation in one transaction and cascade recompute to both tables.
 */
import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { atLeast } from "@/lib/access";
import type { Prop, Row } from "@/lib/props/types";
import { db, schema } from "./db";
import { AppError, lastSiblingPosition, myTeamspaceIds, pageAccess, pageLevels, requirePage } from "./pages";
import type { CurrentUser } from "./session";
import { nextRowNumbers, recompute } from "./table-engine";

const { pages, databaseProps, rowLinks, pageShares } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

export type LinkItem = { id: string; title: string; restricted?: boolean };

/**
 * Checks which target `pageIds` `user` has at least `view` access to.
 * Fast path: checks each unique parent database via `pageAccess`, then checks direct `pageShares` on any
 * remaining rows whose parent database wasn't readable (or that are restricted themselves).
 */
export async function viewableRowIds(user: CurrentUser, targetRows: { id: string; parentId: string | null; accessRestricted: boolean }[]): Promise<Set<string>> {
  if (!targetRows.length) return new Set();
  const parentIds = [...new Set(targetRows.map((r) => r.parentId).filter((x): x is string => Boolean(x)))];
  const parentAccess = new Map<string, boolean>();
  await Promise.all(
    parentIds.map(async (pid) => {
      const a = await pageAccess(user, pid);
      parentAccess.set(pid, Boolean(a?.level && atLeast(a.level, "view")));
    }),
  );

  const ok = new Set<string>();
  const checkIndividually: string[] = [];
  for (const r of targetRows) {
    if (r.accessRestricted || !r.parentId || !parentAccess.get(r.parentId)) checkIndividually.push(r.id);
    else ok.add(r.id);
  }
  if (checkIndividually.length) {
    await Promise.all(
      checkIndividually.map(async (id) => {
        const a = await pageAccess(user, id);
        if (a?.level && atLeast(a.level, "view")) ok.add(id);
      }),
    );
  }
  return ok;
}

/**
 * Loads `row_links` for all relation columns of `props` on `rows` in one indexed query, attaching
 * `LinkItem[]` in memory on `row.props[prop.id]` and returning a `rowTitles` map for `applyView`.
 */
export async function attachLinks<R extends Pick<Row, "id" | "props">>(
  user: CurrentUser,
  props: Pick<Prop, "id" | "type">[],
  rows: R[],
): Promise<Map<string, string>> {
  const rowTitles = new Map<string, string>();
  const relIds = props.filter((p) => p.type === "relation").map((p) => p.id);
  if (!relIds.length || !rows.length) return rowTitles;

  const rowIds = rows.map((r) => r.id);
  const links = await db
    .select({ propId: rowLinks.propId, fromRowId: rowLinks.fromRowId, toRowId: rowLinks.toRowId })
    .from(rowLinks)
    .where(and(inArray(rowLinks.propId, relIds), inArray(rowLinks.fromRowId, rowIds)))
    .orderBy(sql`${rowLinks.position} collate "C"`);
  if (!links.length) return rowTitles;

  const toIds = [...new Set(links.map((l) => l.toRowId))];
  const targetRows = await db
    .select({ id: pages.id, title: pages.title, parentId: pages.parentId, accessRestricted: pages.accessRestricted })
    .from(pages)
    .where(and(inArray(pages.id, toIds), isNull(pages.deletedAt)));

  const allowed = await viewableRowIds(user, targetRows);
  const targetMap = new Map(targetRows.map((r) => [r.id, r]));

  const byCell = new Map<string, LinkItem[]>();
  for (const l of links) {
    const t = targetMap.get(l.toRowId);
    if (!t) continue;
    const restricted = !allowed.has(t.id);
    const title = restricted ? "Restricted row" : t.title || "Untitled";
    rowTitles.set(t.id, title);
    const k = `${l.propId}:${l.fromRowId}`;
    const list = byCell.get(k) ?? [];
    list.push({ id: t.id, title, ...(restricted ? { restricted: true } : {}) });
    byCell.set(k, list);
  }

  for (const r of rows) {
    for (const relId of relIds) {
      const items = byCell.get(`${relId}:${r.id}`);
      if (items?.length) r.props[relId] = items;
    }
  }
  return rowTitles;
}

/**
 * Replaces the linked row ids of `(row.id, prop.id)` in `row_links`, mirroring onto `pairedPropId`
 * when two-way, and recomputes downstream rollups/formulas on both tables in the same transaction.
 */
export async function setRowLinks(
  tx: Tx,
  user: CurrentUser,
  row: { id: string; parentId: string },
  prop: Prop,
  targetRowIds: string[],
) {
  const rel = prop.config?.relation;
  if (!rel?.databaseId) throw new AppError("VALIDATION", "Configure this relation's target table first.");

  const deduped = [...new Set(targetRowIds)];
  const nextIds = rel.limit === 1 ? deduped.slice(0, 1) : deduped;

  const existing = await tx
    .select({ id: rowLinks.id, toRowId: rowLinks.toRowId, position: rowLinks.position })
    .from(rowLinks)
    .where(and(eq(rowLinks.propId, prop.id), eq(rowLinks.fromRowId, row.id)))
    .orderBy(sql`${rowLinks.position} collate "C"`);

  const existingSet = new Set(existing.map((e) => e.toRowId));
  const nextSet = new Set(nextIds);
  const toRemove = existing.filter((e) => !nextSet.has(e.toRowId)).map((e) => e.toRowId);
  const toAdd = nextIds.filter((id) => !existingSet.has(id));

  if (toAdd.length) {
    const valid = await tx
      .select({ id: pages.id, parentId: pages.parentId, accessRestricted: pages.accessRestricted })
      .from(pages)
      .where(and(inArray(pages.id, toAdd), eq(pages.parentId, rel.databaseId), isNull(pages.deletedAt)));
    if (valid.length !== toAdd.length) throw new AppError("VALIDATION", "One or more selected rows aren't in the target table.");
    const allowed = await viewableRowIds(user, valid);
    if (allowed.size !== valid.length) throw new AppError("FORBIDDEN", "You don't have access to link one of those rows.");
  }

  let paired: Prop | null = null;
  if (rel.pairedPropId) {
    const [p] = await tx.select().from(databaseProps).where(eq(databaseProps.id, rel.pairedPropId));
    if (p && p.type === "relation") paired = p as unknown as Prop;
  }

  if (toRemove.length) {
    await tx.delete(rowLinks).where(and(eq(rowLinks.propId, prop.id), eq(rowLinks.fromRowId, row.id), inArray(rowLinks.toRowId, toRemove)));
    if (paired) {
      await tx.delete(rowLinks).where(and(eq(rowLinks.propId, paired.id), eq(rowLinks.toRowId, row.id), inArray(rowLinks.fromRowId, toRemove)));
    }
  }

  if (toAdd.length) {
    const lastPos = existing.at(-1)?.position ?? null;
    const keys = generateNKeysBetween(lastPos, null, toAdd.length);
    await tx
      .insert(rowLinks)
      .values(toAdd.map((toRowId, i) => ({ propId: prop.id, fromRowId: row.id, toRowId, position: keys[i], createdBy: user.id })))
      .onConflictDoNothing();

    if (paired) {
      // If the paired side has limit=1, clear any previous link on each target row before inserting the mirror.
      if (paired.config?.relation?.limit === 1) {
        const displaced = await tx
          .select({ fromRowId: rowLinks.fromRowId, toRowId: rowLinks.toRowId })
          .from(rowLinks)
          .where(and(eq(rowLinks.propId, paired.id), inArray(rowLinks.fromRowId, toAdd)));
        if (displaced.length) {
          await tx.delete(rowLinks).where(and(eq(rowLinks.propId, paired.id), inArray(rowLinks.fromRowId, toAdd)));
          for (const d of displaced) {
            await tx.delete(rowLinks).where(and(eq(rowLinks.propId, prop.id), eq(rowLinks.fromRowId, d.toRowId), eq(rowLinks.toRowId, d.fromRowId)));
          }
        }
      }
      const existingMirrors = await tx
        .select({ fromRowId: rowLinks.fromRowId, position: rowLinks.position })
        .from(rowLinks)
        .where(and(eq(rowLinks.propId, paired.id), inArray(rowLinks.fromRowId, toAdd)))
        .orderBy(sql`${rowLinks.position} collate "C"`);
      const lastByTarget = new Map<string, string>();
      for (const m of existingMirrors) lastByTarget.set(m.fromRowId, m.position);
      await tx
        .insert(rowLinks)
        .values(
          toAdd.map((targetId) => ({
            propId: paired!.id,
            fromRowId: targetId,
            toRowId: row.id,
            position: generateKeyBetween(lastByTarget.get(targetId) ?? null, null),
            createdBy: user.id,
          })),
        )
        .onConflictDoNothing();
    }
  }

  const touchedHere = await recompute(tx, { id: row.parentId, workspaceId: user.workspaceId }, [row.id], [prop.id]);
  const touchedTargets = [...new Set([...toRemove, ...toAdd])];
  const touchedThere =
    paired && touchedTargets.length
      ? await recompute(tx, { id: rel.databaseId, workspaceId: user.workspaceId }, touchedTargets, [paired.id])
      : [];
  return [...touchedHere, ...touchedThere];
}

/** Searches rows in `targetDatabaseId` that `user` is allowed to see (for the relation picker). */
export async function searchLinkableRows(user: CurrentUser, targetDatabaseId: string, query: string): Promise<{ id: string; title: string; iconEmoji: string | null }[]> {
  const q = query.trim();
  const candidates = await db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, parentId: pages.parentId, accessRestricted: pages.accessRestricted })
    .from(pages)
    .where(and(eq(pages.parentId, targetDatabaseId), isNull(pages.deletedAt), q ? ilike(pages.title, `%${q}%`) : undefined))
    .orderBy(sql`${pages.position} collate "C"`)
    .limit(80);
  const allowed = await viewableRowIds(user, candidates);
  return candidates.filter((c) => allowed.has(c.id)).slice(0, 40).map(({ id, title, iconEmoji }) => ({ id, title, iconEmoji }));
}

/** Databases in the workspace that `user` can view, for picking a relation target. */
export async function listViewableDatabases(user: CurrentUser): Promise<{ id: string; title: string; iconEmoji: string | null }[]> {
  const tsIds = await myTeamspaceIds(user);
  const mine = and(isNull(pages.teamspaceId), eq(pages.ownerId, user.id));
  const homeFilter = tsIds.length ? or(inArray(pages.teamspaceId, tsIds), mine)! : mine!;
  const all = await db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, kind: pages.kind, accessRestricted: pages.accessRestricted })
    .from(pages)
    .where(and(eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt), or(homeFilter, sql`exists (select 1 from ${pageShares} s where s.page_id = ${pages.id})`)));
  const levels = await pageLevels(user, all);
  return all
    .filter((p) => p.kind === "database" && levels.get(p.id))
    .sort((a, b) => a.title.localeCompare(b.title))
    .map(({ id, title, iconEmoji }) => ({ id, title, iconEmoji }));
}

const MONTH_LABEL = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const monthTitle = (ym: string) => MONTH_LABEL.format(new Date(`${ym}-01T00:00:00Z`));

/**
 * For Salary bulk-add (package 3C): if the salary table has a "Payroll month" relation pointing at a
 * Payroll months table, finds or creates each month's row ("Dec 2026") there and links every new salary row.
 */
export async function linkPayrollMonthRows(
  tx: Tx,
  user: CurrentUser,
  salaryDb: { id: string; workspaceId: string; teamspaceId: string | null; ownerId: string | null },
  items: { rowId: string; month: string }[],
) {
  if (!items.length) return;
  const props = (await tx.select().from(databaseProps).where(eq(databaseProps.databasePageId, salaryDb.id))) as unknown as Prop[];
  const relProp = props.find((p) => p.type === "relation" && p.config?.relation?.databaseId && /payroll\s*month/i.test(p.name));
  if (!relProp?.config?.relation?.databaseId) return;
  const targetDbId = relProp.config.relation.databaseId;
  const [targetDb] = await tx.select().from(pages).where(and(eq(pages.id, targetDbId), isNull(pages.deletedAt)));
  if (!targetDb) return;

  const uniqueMonths = [...new Set(items.map((x) => x.month))];
  const existingMonthRows = await tx
    .select({ id: pages.id, title: pages.title })
    .from(pages)
    .where(and(eq(pages.parentId, targetDbId), isNull(pages.deletedAt)));
  const byTitle = new Map(existingMonthRows.map((r) => [r.title.trim().toLowerCase(), r.id]));

  const monthRowId = new Map<string, string>();
  const toCreate: { ym: string; title: string }[] = [];
  for (const ym of uniqueMonths) {
    const title = monthTitle(ym);
    const hit = byTitle.get(title.toLowerCase());
    if (hit) monthRowId.set(ym, hit);
    else toCreate.push({ ym, title });
  }

  if (toCreate.length) {
    const keys = generateNKeysBetween(await lastSiblingPosition(targetDb, targetDb.id), null, toCreate.length);
    const numbers = await nextRowNumbers(tx, targetDb.id, toCreate.length);
    const inserted = await tx
      .insert(pages)
      .values(
        toCreate.map((m, i) => ({
          workspaceId: user.workspaceId,
          teamspaceId: targetDb.teamspaceId,
          ownerId: targetDb.ownerId,
          parentId: targetDb.id,
          title: m.title,
          props: {},
          position: keys[i],
          rowNumber: numbers[i],
          createdBy: user.id,
          lastEditedBy: user.id,
          lastEditedAt: new Date(),
          updatedAt: new Date(),
        })),
      )
      .returning({ id: pages.id, title: pages.title });
    for (let i = 0; i < toCreate.length; i++) monthRowId.set(toCreate[i].ym, inserted[i].id);
  }

  const pairedId = relProp.config.relation.pairedPropId;
  for (const item of items) {
    const targetId = monthRowId.get(item.month);
    if (!targetId) continue;
    await tx.insert(rowLinks).values({ propId: relProp.id, fromRowId: item.rowId, toRowId: targetId, position: "a0", createdBy: user.id }).onConflictDoNothing();
    if (pairedId) {
      const [last] = await tx
        .select({ p: rowLinks.position })
        .from(rowLinks)
        .where(and(eq(rowLinks.propId, pairedId), eq(rowLinks.fromRowId, targetId)))
        .orderBy(sql`${rowLinks.position} collate "C" desc`)
        .limit(1);
      await tx
        .insert(rowLinks)
        .values({ propId: pairedId, fromRowId: targetId, toRowId: item.rowId, position: generateKeyBetween(last?.p ?? null, null), createdBy: user.id })
        .onConflictDoNothing();
    }
  }
  await recompute(tx, { id: targetDb.id, workspaceId: user.workspaceId }, [...new Set(monthRowId.values())]);
}
