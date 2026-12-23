import "server-only";
/*
 * 7.2 relations & rollups (TB-5, TB-6, workspace-plan §3.6, package 3C):
 * - Relation links live only in `row_links`, never in `pages.props`.
 * - Reads attach `{ id, title, restricted? }[]` in memory onto `row.props[propId]`, enforcing viewer access
 *   across teamspaces (inaccessible linked rows render as "Restricted row").
 * - Writes write both sides of a two-way relation in one transaction and cascade recompute to both tables.
 */
import { sourceLabel } from "../lib/automations/source-label";
import { and, asc, eq, ilike, inArray, isNull, or, sql, type AnyColumn } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { atLeast } from "@/lib/access";
import { pageObjectKind, type ObjectKind } from "@/lib/object-links";
import type { Prop, PropConfig, Row } from "@/lib/props/types";
import { db, schema } from "./db";
import { AppError, lastSiblingPosition, myTeamspaceIds, pageAccess, pageLevels } from "./pages";
import type { CurrentUser } from "./session";
import { chainLength, SUB_ITEM_LEVELS } from "./sub-items";
import { attachSubtables } from "./subtable";
import { hiddenPropIds } from "./hidden-props";
import { attachStatusHistory } from "./more-types";
import { nextRowNumbers, recompute, withOnRead, type EngineCtx } from "./table-engine";
import { getApiAttribution } from "./api/consumers";
import { homeUnder } from "./page-tree";

const { pages, databaseProps, rowLinks, objectLinks, teamspaces, users, pageShares, pageOrigins, databaseForms } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

/** TB-5: most links one relation cell holds (either side of a two-way relation). */
export const LINK_CAP = 500;

export type LinkItem = { id: string; title: string; restricted?: boolean; /** Set for relations that link any object (7.2.5). */ kind?: ObjectKind; icon?: string | null; /** A teamspace's uploaded icon (/api/files/...). */ iconUrl?: string | null };

/**
 * Which of `targetRows` `user` can open (at least `view`): loads the rows and their ancestors in one query and
 * checks them all at once through pageLevels (M3).
 */
export async function viewableRowIds(user: CurrentUser, targetRows: { id: string; parentId: string | null; accessRestricted: boolean }[]): Promise<Set<string>> {
  if (!targetRows.length) return new Set();
  const ids = [...new Set(targetRows.map((r) => r.id))];
  // Pages with nothing of their own (no restriction, no share, not a meeting) have one level per home, so one of them
  // answers for all: a cell with 20,000 linked rows of one table is one page to work out, not 20,000.
  const found = await db.execute<{ id: string; ids: string[]; parent_id: string | null; teamspace_id: string | null; owner_id: string | null; kind: string; access_restricted: boolean }>(sql`
    select (array_agg(p.id))[1] as id, array_to_json(array_agg(p.id)) as ids, p.parent_id, p.teamspace_id, p.owner_id, p.kind, p.access_restricted
    from pages p where p.workspace_id = ${user.workspaceId} and p.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)
    group by case when p.access_restricted or p.kind = 'meeting' or exists (select 1 from page_shares s where s.page_id = p.id) then p.id end, p.parent_id, p.teamspace_id, p.owner_id, p.kind, p.access_restricted`);
  const levels = await pageLevels(
    user,
    [...found].map((c) => ({ id: c.id, parentId: c.parent_id, teamspaceId: c.teamspace_id, ownerId: c.owner_id, kind: c.kind, accessRestricted: c.access_restricted })),
  );
  return new Set([...found].filter((c) => atLeast(levels.get(c.id), "view")).flatMap((c) => c.ids));
}

/**
 * `rows` is a page tree (root first, each with its parent): the ids that stay when everything the person can't open at
 * view is pruned together with its whole branch. Used by Make a copy and page export, so neither carries out what the
 * person couldn't read in the app.
 */
export async function pruneToViewable(user: CurrentUser, rows: { id: string; parentId: string | null }[], rootId: string): Promise<Set<string>> {
  const ok = await viewableRowIds(user, rows.map((r) => ({ id: r.id, parentId: r.parentId, accessRestricted: false })));
  const kept = new Set<string>([rootId]);
  const parent = new Map(rows.map((r) => [r.id, r.parentId]));
  const keep = (id: string): boolean => {
    if (kept.has(id)) return true;
    const p = parent.get(id);
    if (!ok.has(id) || !p || !keep(p)) return false;
    kept.add(id);
    return true;
  };
  for (const r of rows) keep(r.id);
  return new Set(rows.map((r) => r.id).filter((id) => kept.has(id)));
}

/**
 * recompute() returns rows in every table a change cascaded to; a reply to the client keeps only the ones `user`
 * can open (a rollup elsewhere may sit in a table they can't see). viewableRowIds loads each row's chain itself.
 */
export async function onlyViewable<T extends { id: string }>(user: CurrentUser, rows: T[]): Promise<T[]> {
  const ok = await viewableRowIds(user, rows.map((r) => ({ id: r.id, parentId: null, accessRestricted: false })));
  const seen = rows.filter((r) => ok.has(r.id));
  // 7.6 AC-25: a write's reply carries recomputed values; the ones hidden from this person stay on the server.
  const hidden = await hiddenPropIds(user);
  if (!hidden.size) return seen;
  return seen.map((r) => {
    const c = (r as { computed?: Record<string, unknown> }).computed;
    return c ? { ...r, computed: Object.fromEntries(Object.entries(c).filter(([k]) => !hidden.has(k))) } : r;
  });
}

/**
 * C1: a table's rows with every value computed on read filled in for `user` (volatile formulas, and rollups and
 * relation formulas over tables some viewers can't open), from only the linked rows they can open.
 */
export async function withReadValues<R extends Row>(user: CurrentUser, databaseId: string, rows: R[], props: Prop[], people: { id: string; name: string }[], now = new Date()): Promise<R[]> {
  const ctx: EngineCtx = { people: new Map(people.map((p) => [p.id, { name: p.name, email: "" }])), now };
  // Sub-table counts go in before the on-read pass, so formulas over them see them.
  return withOnRead(db, databaseId, await attachFormOrigins(await attachStatusHistory(await attachSubtables(rows, props, () => hiddenPropIds(user)), props), props), props, ctx, (targets) => viewableRowIds(user, targets));
}

/** Rows made by a form show "Form: <name>" in their Created by column (the origin is in page_origins). Skipped when the table has no such column. */
async function attachFormOrigins<R extends Row>(rows: R[], props: Prop[]): Promise<R[]> {
  if (!rows.length || !props.some((p) => p.type === "created_by")) return rows;
  // One array parameter, as in getApiAttribution: a narrow read asks about every row of the table.
  const ids = sql`${`{${rows.map((r) => r.id).join(",")}}`}::uuid[]`;
  const found = await db
    .select({ id: pageOrigins.pageId, name: databaseForms.name })
    .from(pageOrigins)
    .innerJoin(databaseForms, eq(databaseForms.id, pageOrigins.sourceId))
    .where(and(eq(pageOrigins.source, "form"), sql`${pageOrigins.pageId} = any(${ids})`));
  const via = new Map(found.map((f) => [f.id, `Form: ${f.name}`]));
  for (const [id, label] of await getApiAttribution(rows.map((r) => r.id))) via.set(id, label); // 7.7: rows an API token made
  // 7.9: rows a connector, webhook or workflow made.
  const { rowChangeLog } = schema;
  for (const c of await db.select({ id: rowChangeLog.pageId, kind: rowChangeLog.kind, label: rowChangeLog.label }).from(rowChangeLog).where(and(eq(rowChangeLog.created, true), sql`${rowChangeLog.pageId} = any(${ids})`)))
    via.set(c.id, sourceLabel(c.kind, c.label));
  if (!via.size) return rows;
  return rows.map((r) => (via.has(r.id) ? { ...r, meta: { ...r.meta, createdVia: via.get(r.id)! } } : r));
}

/** More rows than this are most of their table: its links are read by column alone, and only the ones for `rows` are used. */
const MANY = 5000;

/**
 * Loads `row_links` for all relation columns of `props` on `rows` in one indexed query, attaching
 * `LinkItem[]` in memory on `row.props[prop.id]` and returning a `rowTitles` map for `applyView`.
 */
export async function attachLinks<R extends Pick<Row, "id" | "props">>(
  user: CurrentUser,
  props: (Pick<Prop, "id" | "type"> & { config?: PropConfig })[],
  rows: R[],
): Promise<Map<string, string>> {
  const rowTitles = new Map<string, string>();
  const relIds = props.filter((p) => p.type === "relation").map((p) => p.id);
  if (!relIds.length || !rows.length) return rowTitles;
  const anyIds = new Set(props.filter((p) => p.type === "relation" && p.config?.links).map((p) => p.id)); // 7.2.5: link any object

  const rowIds = rows.map((r) => r.id);
  // One parameter however many ids: a table's every row, or a cell with thousands of links.
  const among = (column: AnyColumn, ids: string[]) => sql`${column} in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)`;
  // Plain SQL: a cell can hold thousands of links, and building each row through the query builder cost more than reading it.
  const list = (ids: string[]) => sql`(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)`;
  const links = [...(await db.execute<{ propId: string; fromRowId: string; toRowId: string; position: string }>(sql`
    select prop_id as "propId", from_row_id as "fromRowId", to_row_id as "toRowId", position from row_links
    where prop_id in ${list(relIds)} ${rowIds.length > MANY ? sql`` : sql`and from_row_id in ${list(rowIds)}`} order by position collate "C"`))];
  const objs = anyIds.size
    ? await db
        .select({ propId: objectLinks.propId, fromRowId: objectLinks.fromRowId, teamspaceId: objectLinks.teamspaceId, userId: objectLinks.userId, position: objectLinks.position })
        .from(objectLinks)
        .where(and(inArray(objectLinks.propId, [...anyIds]), among(objectLinks.fromRowId, rowIds)))
    : [];
  if (!links.length && !objs.length) return rowTitles;

  const toIds = [...new Set(links.map((l) => l.toRowId))];
  type Target = { id: string; title: string; parentId: string | null; accessRestricted: boolean; kind: string; iconEmoji: string | null; parentKind: string | null };
  const targetRows = toIds.length
    ? [...(await db.execute<Target>(sql`
        select p.id, p.title, p.parent_id as "parentId", p.access_restricted as "accessRestricted", p.kind, p.icon_emoji as "iconEmoji", d.kind as "parentKind"
        from pages p left join pages d on d.id = p.parent_id where p.id in ${list(toIds)} and p.deleted_at is null`))]
    : [];

  const allowed = await viewableRowIds(user, targetRows);
  const targetMap = new Map(targetRows.map((r) => [r.id, r]));

  const byCell = new Map<string, { pos: string; item: LinkItem }[]>();
  const put = (k: string, pos: string, item: LinkItem) => {
    const list = byCell.get(k);
    if (list) list.push({ pos, item });
    else byCell.set(k, [{ pos, item }]);
  };
  for (const l of links) {
    const t = targetMap.get(l.toRowId);
    if (!t) continue;
    const restricted = !allowed.has(t.id);
    const title = restricted ? "Restricted row" : t.title || "Untitled";
    rowTitles.set(t.id, title);
    const kind = anyIds.has(l.propId) ? (pageObjectKind(t.kind, t.parentKind === "database") ?? "page") : undefined;
    put(`${l.propId}:${l.fromRowId}`, l.position, { id: t.id, title, ...(restricted ? { restricted: true } : {}), ...(kind ? { kind, ...(restricted ? {} : { icon: t.iconEmoji }) } : {}) });
  }
  if (objs.length) {
    const tsIds = [...new Set(objs.flatMap((o) => (o.teamspaceId ? [o.teamspaceId] : [])))];
    const userIds = [...new Set(objs.flatMap((o) => (o.userId ? [o.userId] : [])))];
    const mine = new Set(await myTeamspaceIds(user));
    const tsMap = new Map((tsIds.length ? await db.select({ id: teamspaces.id, name: teamspaces.name, icon: teamspaces.iconEmoji, iconUrl: teamspaces.iconUrl }).from(teamspaces).where(inArray(teamspaces.id, tsIds)) : []).map((t) => [t.id, t])); // name, icon_emoji, icon_url
    const userMap = new Map((userIds.length ? await db.select({ id: users.id, name: users.name }).from(users).where(and(inArray(users.id, userIds), eq(users.active, true))) : []).map((u) => [u.id, u.name]));
    for (const o of objs) {
      const id = (o.teamspaceId ?? o.userId)!;
      const kind: ObjectKind = o.teamspaceId ? "teamspace" : "person";
      const ts = o.teamspaceId ? tsMap.get(id) : undefined;
      const name = o.teamspaceId ? ts?.name : userMap.get(id);
      if (name === undefined) continue; // an inactive person is hidden, like a trashed page
      const restricted = kind === "teamspace" && !mine.has(id);
      rowTitles.set(id, restricted ? "Restricted row" : name);
      put(`${o.propId}:${o.fromRowId}`, o.position, { id, title: restricted ? "Restricted row" : name, kind, ...(restricted ? { restricted: true } : ts ? { icon: ts.icon, iconUrl: ts.iconUrl } : {}) });
    }
  }

  for (const r of rows) {
    for (const relId of relIds) {
      const items = byCell.get(`${relId}:${r.id}`);
      if (!items?.length) continue;
      if (anyIds.has(relId)) items.sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : 0));
      r.props[relId] = items.map((i) => i.item);
    }
  }
  return rowTitles;
}

export type LaterTotals = Map<string, { rows: Set<string>; columns: Set<string> }>;

export async function recomputeLater(tx: Tx, workspaceId: string, later: LaterTotals) {
  const out: Awaited<ReturnType<typeof recompute>> = [];
  for (const [id, x] of later) out.push(...(await recompute(tx, { id, workspaceId }, [...x.rows], [...x.columns])));
  return out;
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
  /** Rows made a moment ago in this same transaction by the person (not yet visible to the access check). */
  justMade: string[] = [],
  /** Many cells at once (paste): collect what to recompute here instead, for one recompute at the end (recomputeLater). */
  later?: LaterTotals,
) {
  const rel = prop.config?.relation;
  if (!rel?.databaseId) throw new AppError("VALIDATION", "Configure this relation's target table first.");

  const deduped = [...new Set(targetRowIds)];
  const nextIds = rel.limit === 1 ? deduped.slice(0, 1) : deduped;
  const self = rel.databaseId === row.parentId;
  if (self && nextIds.includes(row.id)) throw new AppError("VALIDATION", "A row can't link to itself.");

  let paired: Prop | null = null;
  if (rel.pairedPropId) {
    const [p] = await tx.select().from(databaseProps).where(eq(databaseProps.id, rel.pairedPropId));
    if (p && p.type === "relation") paired = p as unknown as Prop;
  }
  // TB-5: the link counts as an edit of the source row only; the other table's side is written by the engine (view on the target is enough).
  if (nextIds.length > LINK_CAP) throw new AppError("LIMIT", `A cell can link at most ${LINK_CAP} rows.`);

  const existing = await tx
    .select({ id: rowLinks.id, toRowId: rowLinks.toRowId, position: rowLinks.position })
    .from(rowLinks)
    .where(and(eq(rowLinks.propId, prop.id), eq(rowLinks.fromRowId, row.id)))
    .orderBy(sql`${rowLinks.position} collate "C"`);

  const existingSet = new Set(existing.map((e) => e.toRowId));
  const nextSet = new Set(nextIds);
  // TB-5 (8): links to rows in Trash aren't shown, so a client never sends them back; they stay and return with the row (unless a new pick replaces them).
  const trashed = existing.length
    ? new Set((await tx.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, existing.map((e) => e.toRowId)), sql`${pages.deletedAt} is not null`))).map((r) => r.id))
    : new Set<string>();
  const replacing = rel.limit === 1 && nextIds.length > 0;
  const toRemove = existing.filter((e) => !nextSet.has(e.toRowId) && (replacing || !trashed.has(e.toRowId))).map((e) => e.toRowId);
  const toAdd = nextIds.filter((id) => !existingSet.has(id));

  if (toAdd.length) {
    const valid = await tx
      .select({ id: pages.id, parentId: pages.parentId, accessRestricted: pages.accessRestricted })
      .from(pages)
      .where(and(inArray(pages.id, toAdd), eq(pages.parentId, rel.databaseId), isNull(pages.deletedAt)));
    if (valid.length !== toAdd.length) throw new AppError("VALIDATION", "One or more selected rows aren't in the target table.");
    const allowed = await viewableRowIds(user, valid.filter((v) => !justMade.includes(v.id)));
    if (allowed.size !== valid.filter((v) => !justMade.includes(v.id)).length) throw new AppError("FORBIDDEN", "You don't have access to link one of those rows.");
    // H4: in a self-relation with a parent side (limit 1), a row can't end up under itself.
    const parentProp = self && rel.limit === 1 ? prop : self && paired?.config?.relation?.limit === 1 ? paired : null;
    if (parentProp) {
      const pairs = parentProp === prop ? toAdd.map((parent) => ({ child: row.id, parent })) : toAdd.map((child) => ({ child, parent: row.id }));
      for (const { child, parent } of pairs) {
        const up = await tx.execute<{ id: string }>(sql`
          with recursive up as (
            select ${parent}::uuid as id, 0 as d
            union
            select l.to_row_id, up.d + 1 from row_links l join up on l.from_row_id = up.id where l.prop_id = ${parentProp.id} and up.d < 100
          ) select id from up`);
        if ([...up].some((r) => r.id === child)) throw new AppError("VALIDATION", "That would put a row inside its own sub-items.");
        // TB-17 logic 1: at most 5 levels, counting what is already above the parent and below the child.
        if (parentProp.config.relation?.parentItem && (await chainLength(tx, parentProp.id, parent, "up")) + (await chainLength(tx, parentProp.id, child, "down")) > SUB_ITEM_LEVELS)
          throw new AppError("LIMIT", `Sub-items go at most ${SUB_ITEM_LEVELS} levels deep.`);
      }
    }
  }

  if (paired && toAdd.length) {
    const full = await tx
      .select({ id: rowLinks.fromRowId })
      .from(rowLinks)
      .where(and(eq(rowLinks.propId, paired.id), inArray(rowLinks.fromRowId, toAdd)))
      .groupBy(rowLinks.fromRowId)
      .having(sql`count(*) >= ${LINK_CAP}`);
    if (full.length && paired.config?.relation?.limit !== 1) throw new AppError("LIMIT", `A cell can link at most ${LINK_CAP} rows, and one of those rows is already at that on its side.`);
  }

  const displacedFrom = new Set<string>();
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
            displacedFrom.add(d.toRowId); // M5: the old owner lost a link, so its rollups change too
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

  if (toAdd.length || toRemove.length) await tx.update(pages).set({ lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() }).where(eq(pages.id, row.id));
  const touchedTargets = [...new Set([...toRemove, ...toAdd])];
  if (later) {
    const note = (table: string, ids: string[], column: string) => {
      const x = later.get(table) ?? { rows: new Set<string>(), columns: new Set<string>() };
      for (const id of ids) x.rows.add(id);
      x.columns.add(column);
      later.set(table, x);
    };
    note(row.parentId, [row.id, ...displacedFrom], prop.id);
    if (paired && touchedTargets.length) note(rel.databaseId, touchedTargets, paired.id);
    return [];
  }
  const touchedHere = await recompute(tx, { id: row.parentId, workspaceId: user.workspaceId }, [...new Set([row.id, ...displacedFrom])], [prop.id]);
  const touchedThere =
    paired && touchedTargets.length
      ? await recompute(tx, { id: rel.databaseId, workspaceId: user.workspaceId }, touchedTargets, [paired.id])
      : [];
  return [...touchedHere, ...touchedThere];
}

export const LINK_PAGE = 30;
export type LinkTarget = { id: string; title: string; iconEmoji: string | null };

/**
 * Searches rows in `targetDatabaseId` that `user` is allowed to see (for the relation picker): title or row ID
 * (a number, `#12`, `TASK-12`, or the row's page id), most recently edited first, 30 at a time (`cursor` is the offset
 * `next` returned), leaving out rows already linked from `exclude` (the cell being edited).
 */
export async function searchLinkableRows(
  user: CurrentUser,
  targetDatabaseId: string,
  query: string,
  cursor = 0,
  exclude?: { rowId: string; propId: string },
): Promise<{ rows: LinkTarget[]; next: number | null }> {
  const q = query.trim();
  const num = /^(?:[a-z][a-z0-9_]*[-_ ]?)?#?(\d{1,9})$/i.exec(q)?.[1];
  const like = q.replace(/[\\%_]/g, (c) => `\\${c}`);
  const match = q
    ? or(
        ilike(pages.title, `%${like}%`),
        num ? eq(pages.rowNumber, Number(num)) : undefined,
        /^[0-9a-f]{8}(-[0-9a-f]{4}){0,3}(-[0-9a-f]{12})?$/i.test(q) ? sql`${pages.id}::text like ${q.toLowerCase() + "%"}` : undefined,
      )
    : undefined;
  const linked = exclude
    ? sql`${pages.id} <> ${exclude.rowId} and not exists (select 1 from ${rowLinks} l where l.prop_id = ${exclude.propId} and l.from_row_id = ${exclude.rowId} and l.to_row_id = ${pages.id})`
    : undefined;
  const raw = await db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, parentId: pages.parentId, accessRestricted: pages.accessRestricted })
    .from(pages)
    .where(and(eq(pages.parentId, targetDatabaseId), isNull(pages.deletedAt), match, linked))
    .orderBy(sql`${pages.lastEditedAt} desc nulls last`, sql`${pages.createdAt} desc`, pages.id)
    .limit(LINK_PAGE)
    .offset(Math.max(0, Math.floor(cursor)));
  const allowed = await viewableRowIds(user, raw);
  return {
    rows: raw.filter((c) => allowed.has(c.id)).map(({ id, title, iconEmoji }) => ({ id, title, iconEmoji })),
    next: raw.length === LINK_PAGE ? cursor + LINK_PAGE : null,
  };
}

/** Databases in the workspace that `user` can view, for picking a relation target. */
export async function listViewableDatabases(user: CurrentUser): Promise<{ id: string; title: string; iconEmoji: string | null; teamspace: string | null; privateTeamspace: boolean }[]> {
  const tsIds = await myTeamspaceIds(user);
  const mine = and(isNull(pages.teamspaceId), eq(pages.ownerId, user.id));
  const homeFilter = tsIds.length ? or(inArray(pages.teamspaceId, tsIds), mine)! : mine!;
  const all = await db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, kind: pages.kind, accessRestricted: pages.accessRestricted })
    .from(pages)
    .where(and(eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt), or(homeFilter, sql`exists (select 1 from ${pageShares} s where s.page_id = ${pages.id})`)));
  const levels = await pageLevels(user, all);
  const spaces = new Map((await db.select({ id: schema.teamspaces.id, name: schema.teamspaces.name, visibility: schema.teamspaces.visibility }).from(schema.teamspaces).where(eq(schema.teamspaces.workspaceId, user.workspaceId))).map((t) => [t.id, t]));
  return all
    .filter((p) => p.kind === "database" && levels.get(p.id))
    .sort((a, b) => a.title.localeCompare(b.title))
    .map(({ id, title, iconEmoji, teamspaceId }) => {
      const t = teamspaceId ? spaces.get(teamspaceId) : undefined;
      return { id, title, iconEmoji, teamspace: t?.name ?? null, privateTeamspace: t?.visibility === "private" };
    });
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
  // M1: months are created and linked only for someone who can edit the Payroll months table.
  const access = await pageAccess(user, targetDb.id);
  if (!atLeast(access?.level, "edit")) return;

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
    const home = await homeUnder(tx, targetDb.id);
    const inserted = await tx
      .insert(pages)
      .values(
        toCreate.map((m, i) => ({
          workspaceId: user.workspaceId,
          ...home,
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

  // M3: one insert per side, whatever the number of rows.
  const pairedId = relProp.config.relation.pairedPropId;
  const links = items.flatMap((item) => (monthRowId.get(item.month) ? [{ rowId: item.rowId, targetId: monthRowId.get(item.month)! }] : []));
  if (!links.length) return;
  await tx
    .insert(rowLinks)
    .values(links.map((l) => ({ propId: relProp.id, fromRowId: l.rowId, toRowId: l.targetId, position: "a0", createdBy: user.id })))
    .onConflictDoNothing();
  if (pairedId) {
    const targets = [...new Set(links.map((l) => l.targetId))];
    const last = new Map<string, string>();
    for (const m of await tx
      .select({ from: rowLinks.fromRowId, p: rowLinks.position })
      .from(rowLinks)
      .where(and(eq(rowLinks.propId, pairedId), inArray(rowLinks.fromRowId, targets)))
      .orderBy(sql`${rowLinks.position} collate "C"`))
      last.set(m.from, m.p);
    const values = targets.flatMap((t) => {
      const mine = links.filter((l) => l.targetId === t);
      const keys = generateNKeysBetween(last.get(t) ?? null, null, mine.length);
      return mine.map((l, i) => ({ propId: pairedId, fromRowId: t, toRowId: l.rowId, position: keys[i], createdBy: user.id }));
    });
    await tx.insert(rowLinks).values(values).onConflictDoNothing();
  }
  await recompute(tx, { id: targetDb.id, workspaceId: user.workspaceId }, [...new Set(monthRowId.values())]);
}

/**
 * TB-5 (10): "Allow several" switched off on `propId`: the first link by position stays for each row, the rest go
 * (with their mirror on the paired column), and both tables recompute. `pairedId`/`pairedDb` are the other side, if any.
 */
export async function shrinkToOneLink(tx: Tx, user: CurrentUser, prop: { id: string; databasePageId: string }, paired: { id: string; databasePageId: string } | null) {
  const gone = await tx.execute<{ from_row_id: string; to_row_id: string }>(sql`
    delete from row_links where id in (
      select id from (select l.id, row_number() over (partition by l.from_row_id order by l.position collate "C", l.created_at, l.id) rn from row_links l where l.prop_id = ${prop.id}) x where rn > 1
    ) returning from_row_id, to_row_id`);
  const pairs = [...gone];
  if (!pairs.length) return;
  const froms = [...new Set(pairs.map((g) => g.from_row_id))];
  const tos = [...new Set(pairs.map((g) => g.to_row_id))];
  if (paired) {
    await tx.execute(sql`delete from row_links l using (select * from unnest(${sql.raw(`array[${pairs.map((g) => `'${g.from_row_id}'`).join(",")}]::uuid[]`)}, ${sql.raw(`array[${pairs.map((g) => `'${g.to_row_id}'`).join(",")}]::uuid[]`)})) as d(f, t) where l.prop_id = ${paired.id} and l.from_row_id = d.t and l.to_row_id = d.f`);
    await recompute(tx, { id: paired.databasePageId, workspaceId: user.workspaceId }, tos, [paired.id]);
  }
  await recompute(tx, { id: prop.databasePageId, workspaceId: user.workspaceId }, froms, [prop.id]);
}
