/*
 * Table engine (workspace-plan §3.3, package 1D): keeps pages.computed in step with pages.props.
 * - Graph: per table, formula columns and the columns they read (config.formula.deps). Evaluated in
 *   topological order; a column caught in a cycle gets an error value instead of a result.
 * - On a cell write (setCell, bulk add): recompute what is downstream of the changed column, for the changed
 *   rows, in the same transaction, and hand back {id, computed} for each touched row.
 * - Backfill (a formula is created or edited): every row, written in chunks of 1,000.
 * - Volatile formulas (now(), today()) are not stored: views evaluate them on read.
 * - Relations and rollups (3C, §3.6): rollups are stored in pages.computed like formulas. A write cascades to
 *   rows in other tables (or the same one, for self-relations) whose rollups or relation formulas read a
 *   changed column, found through row_links; at most 10 hops.
 * Pure parts (order, computeRow, rollupValue, findCrossCycle, planPeopleRows) take no database, so the node:test
 * loads this file; no "server-only" import for the same reason. Callers check access first.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { compile, evaluate, formulaConfig } from "@/lib/formula";
import type { DefConfig } from "@/lib/db-templates";
import { REGISTRY, textOf, valueOf } from "@/lib/props/registry";
import type { Prop, PropConfig, Row } from "@/lib/props/types";
import { calculate, compileFilter, type ViewCtx } from "@/lib/views/apply";
import type { FilterGroup } from "@/lib/views/spec";
import type { db as Db } from "./db";
import { schema } from "./db";

const { pages, databaseProps, users, rowLinks } = schema;
type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0] | typeof Db;
export type Computed = Record<string, unknown>;
/** Rows a relation links to from a row, and the columns of the table it points at (3C). */
export type RelCtx = { rows(relPropId: string, rowId: string): Row[]; props(relPropId: string): Prop[] };
export type EngineCtx = { people: Map<string, { name: string; email: string }>; now: Date; rel?: RelCtx };

const isFormula = (p: Prop) => p.type === "formula" && Boolean(p.config?.formula?.ast) && !p.config.formula!.error;
const isRollup = (p: Prop) => p.type === "rollup" && Boolean(p.config?.rollup?.relationPropId && p.config.rollup.targetPropId);
/** Columns of the same table a computed column reads: a formula's deps, a rollup's relation. */
const reads = (p: Prop): string[] => (isFormula(p) ? (p.config.formula!.deps ?? []) : isRollup(p) ? [p.config.rollup!.relationPropId] : []);

/**
 * Formula columns in evaluation order (each after every formula it reads), plus the ids caught in a cycle
 * (or reading one), which are left out of the order.
 */
export function formulaOrder(props: Prop[]): { order: Prop[]; cyclic: Set<string> } {
  const formulas = new Map(props.filter(isFormula).map((p) => [p.id, p]));
  const order: Prop[] = [];
  const state = new Map<string, "visiting" | "done" | "cyclic">();
  const visit = (id: string): boolean => {
    const s = state.get(id);
    if (s === "done") return true;
    if (s === "visiting" || s === "cyclic") return false;
    state.set(id, "visiting");
    const p = formulas.get(id)!;
    const ok = (p.config.formula!.deps ?? []).filter((d) => formulas.has(d)).every(visit);
    state.set(id, ok ? "done" : "cyclic");
    if (ok) order.push(p);
    return ok;
  };
  for (const id of formulas.keys()) visit(id);
  return { order, cyclic: new Set([...state].filter(([, s]) => s === "cyclic").map(([id]) => id)) };
}

/** The changed columns plus every formula or rollup that reads them, directly or through others. */
export function downstream(props: Prop[], changed: string[]): Set<string> {
  const out = new Set(changed);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of props) if (!out.has(p.id) && reads(p).some((d) => out.has(d))) out.add(p.id), (grew = true);
  }
  return out;
}

/** A formula result as stored in pages.computed: plain JSON; a runtime error becomes {error}. */
function storable(v: unknown): unknown {
  if (v === undefined || (typeof v === "number" && !Number.isFinite(v))) return null;
  if (v instanceof Date) return v.toISOString();
  return v;
}

/** Formulas that read now()/today(), directly or through another formula: evaluated on read, never stored. */
export function volatileIds(props: Prop[]): Set<string> {
  return downstream(props, props.filter((p) => isFormula(p) && p.config.formula!.volatile).map((p) => p.id));
}

/**
 * Evaluates `only` (default: all) formulas of one row in dependency order. Formulas read earlier results from
 * row.computed, so the row's existing computed values are the starting point. Volatile formulas are left out
 * (and dropped) unless `mode` is "volatile", which evaluates only them, for a read.
 */
export function computeRow(row: Row, props: Prop[], ctx: EngineCtx, only?: Set<string>, order = formulaOrder(props), mode: "store" | "volatile" = "store"): Computed {
  const computed: Computed = { ...row.computed };
  for (const id of order.cyclic) computed[id] = { error: "This formula reads itself through another formula." };
  const live: Row = { ...row, computed };
  const vol = volatileIds(props);
  // Rollups first (they read other rows only), then formulas, which may read them. Without links loaded, keep them.
  const rel = ctx.rel;
  if (rel && mode === "store") for (const p of props) if (isRollup(p) && (!only || only.has(p.id))) computed[p.id] = storable(rollupValue(p, rel.rows(p.config.rollup!.relationPropId, row.id), rel.props(p.config.rollup!.relationPropId), ctx));
  for (const p of order.order) {
    if (only && !only.has(p.id)) continue;
    if (vol.has(p.id) !== (mode === "volatile")) {
      if (mode === "store") delete computed[p.id];
      continue;
    }
    let v: unknown;
    try {
      v = evaluate(p.config.formula!.ast, { row: live, props, people: ctx.people, now: ctx.now, ...(rel ? { related: (id: string) => rel.rows(id, row.id), relatedProps: (id: string) => rel.props(id) } : {}) });
    } catch (e) {
      v = { error: (e as Error).message };
    }
    computed[p.id] = storable(v);
  }
  // Results of columns that are no longer formulas don't linger.
  const formulaIds = new Set(props.filter((p) => p.type === "formula" || p.type === "rollup").map((p) => p.id));
  for (const k of Object.keys(computed)) if (!formulaIds.has(k)) delete computed[k];
  return computed;
}

/** Rows with their volatile formulas (now/today) filled in, for a view or an export. Rows without any are returned as is. */
export function withVolatile<R extends Row>(rows: R[], props: Prop[], ctx: EngineCtx): R[] {
  if (!volatileIds(props).size) return rows;
  const order = formulaOrder(props);
  return rows.map((r) => ({ ...r, computed: computeRow(r, props, ctx, undefined, order, "volatile") }));
}

/**
 * A formula's stored config, compiled from its text against the table's columns (cycles through selfId are errors).
 * Relation columns that carry `related` (their table's columns, see loadProps) allow current.prop("X") through them.
 */
export function compileFormula(text: string, props: (Pick<Prop, "id" | "name" | "type"> & { config?: PropConfig })[], selfId: string): NonNullable<PropConfig["formula"]> {
  return formulaConfig(compile(text, props as Prop[], { selfId, related: relatedOf(props) }));
}
/** Relation id → the related table's columns, from relation columns that carry them. */
export const relatedOf = (props: object[]): Record<string, Prop[]> =>
  Object.fromEntries((props as (Prop & { related?: Prop[] })[]).filter((p) => p.type === "relation" && p.related).map((p) => [p.id, p.related!]));

/**
 * Compiles every formula column of a new table (template or saved definition) from its text. A formula's
 * result type depends on the formulas it reads, so this repeats until nothing changes (at most once per formula).
 */
export function compileAll<T extends { id: string; name: string; type: Prop["type"]; config: DefConfig | PropConfig }>(props: T[]): (T & { config: PropConfig })[] {
  let out = props.map((p) => ({ ...p, config: { ...p.config } as PropConfig }));
  const formulas = out.filter((p) => p.type === "formula" && p.config.formula?.text !== undefined).length;
  for (let pass = 0; pass <= formulas; pass++) {
    const before = JSON.stringify(out.map((p) => p.config.formula?.type));
    out = out.map((p) => {
      const f = p.config.formula;
      if (p.type !== "formula" || f?.text === undefined) return p;
      return { ...p, config: { ...p.config, formula: { ...compileFormula(f.text, out, p.id), ...(f.format ? { format: f.format } : {}) } } };
    });
    if (pass > 0 && JSON.stringify(out.map((p) => p.config.formula?.type)) === before) break;
  }
  return out;
}

/* ---------- database ---------- */

const propCols = { id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, options: databaseProps.options, config: databaseProps.config, description: databaseProps.description };
/** A table's columns with config, for the engine. Relation columns also carry `related`: their table's columns (3C). */
export async function loadProps(tx: Tx, databaseId: string): Promise<Prop[]> {
  const rows = (await tx.select(propCols).from(databaseProps).where(eq(databaseProps.databasePageId, databaseId)).orderBy(sql`${databaseProps.position} collate "C"`)) as Prop[];
  return withRelated(tx, rows);
}
/** Gives each relation column `related`, the columns of the table it points at (one query for all of them). */
export async function withRelated<P extends Pick<Prop, "type" | "config">>(tx: Tx, props: P[]): Promise<(P & { related?: Prop[] })[]> {
  const targets = [...new Set(props.flatMap((p) => (p.type === "relation" && p.config?.relation?.databaseId ? [p.config.relation.databaseId] : [])))];
  if (!targets.length) return props;
  const all = await tx.select({ ...propCols, databasePageId: databaseProps.databasePageId }).from(databaseProps).where(inArray(databaseProps.databasePageId, targets)).orderBy(sql`${databaseProps.position} collate "C"`);
  return props.map((p) => (p.type === "relation" && p.config?.relation?.databaseId ? { ...p, related: all.filter((x) => x.databasePageId === p.config.relation!.databaseId).map(({ databasePageId: _, ...x }) => x as Prop) } : p));
}

export async function engineCtx(tx: Tx, workspaceId: string): Promise<EngineCtx> {
  const people = await tx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.workspaceId, workspaceId));
  return { people: new Map(people.map((p) => [p.id, { name: p.name, email: p.email }])), now: new Date() };
}

const CHUNK = 1000;

const rowCols = { id: pages.id, title: pages.title, props: pages.props, computed: pages.computed, createdAt: pages.createdAt, createdBy: pages.createdBy, editedAt: pages.lastEditedAt, editedBy: pages.lastEditedBy, number: pages.rowNumber };
type RowRec = { id: string; title: string; props: Record<string, unknown> | null; computed: Record<string, unknown> | null; createdAt: Date; createdBy: string; editedAt: Date | null; editedBy: string | null; number: number | null };
const toRow = (r: RowRec): Row => ({
  id: r.id,
  title: r.title,
  props: r.props ?? {},
  computed: r.computed ?? {},
  meta: { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: r.editedAt?.toISOString() ?? null, editedBy: r.editedBy, number: r.number },
});

/**
 * Recomputes stored formula and rollup results. `rowIds` null: every live row (backfill). `changed`: the columns
 * that changed (only what is downstream of them is evaluated); null: everything. Writes only rows whose computed
 * value differs, then cascades to rows elsewhere whose rollups or relation formulas read what changed (3C).
 * Returns {id, computed} for every row it evaluated, here and in the tables the change reached.
 */
export async function recompute(tx: Tx, database: { id: string; workspaceId: string }, rowIds: string[] | null, changed: string[] | null = null, hops = 0): Promise<{ id: string; computed: Computed }[]> {
  if (rowIds && !rowIds.length) return [];
  const props = await loadProps(tx, database.id);
  const dirty = changed ? downstream(props, changed) : null;
  const todo = props.filter((p) => (isFormula(p) || isRollup(p)) && (!dirty || dirty.has(p.id)));
  let out: { id: string; computed: Computed }[] = [];
  if (todo.length) {
    const [ctx, recs] = await Promise.all([
      engineCtx(tx, database.workspaceId),
      tx.select(rowCols).from(pages).where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt), rowIds ? inArray(pages.id, rowIds) : undefined)),
    ]);
    // Links only for the relations this run reads: rollups' relations and relations that formulas read.
    const relIds = new Set(todo.flatMap((p) => reads(p)).filter((id) => props.find((x) => x.id === id)?.type === "relation"));
    if (relIds.size) ctx.rel = await loadRelCtx(tx, props, [...relIds], recs.map((r) => r.id));
    const only = dirty ?? undefined;
    const order = formulaOrder(props);
    const rows = recs.map((r) => {
      const computed = computeRow(toRow(r), props, ctx, only, order);
      return { id: r.id, computed, changed: JSON.stringify(computed) !== JSON.stringify(r.computed ?? {}) };
    });
    const write = rows.filter((r) => r.changed);
    for (let i = 0; i < write.length; i += CHUNK) {
      const part = write.slice(i, i + CHUNK);
      const values = sql.join(part.map((r) => sql`(${r.id}::uuid, ${JSON.stringify(r.computed)}::jsonb)`), sql`, `);
      await tx.execute(sql`update pages set computed = v.c from (values ${values}) as v(id, c) where pages.id = v.id`);
    }
    out = rows.map(({ id, computed }) => ({ id, computed }));
  }
  if (hops >= MAX_HOPS) return out;
  for (const dep of await dependents(tx, database.id, dirty)) {
    const from = await tx
      .selectDistinct({ id: rowLinks.fromRowId })
      .from(rowLinks)
      .where(and(eq(rowLinks.propId, dep.relId), rowIds ? inArray(rowLinks.toRowId, rowIds) : undefined));
    if (from.length) out = out.concat(await recompute(tx, { id: dep.tableId, workspaceId: database.workspaceId }, from.map((r) => r.id), dep.propIds, hops + 1));
  }
  return out;
}

/** ponytail: a change reaches at most 10 tables deep; cycles are refused on save (findCrossCycle), this is the backstop. */
const MAX_HOPS = 10;

/** Ids of the cells' related-table columns a formula reads through a relation: [relationId, columnId] pairs. */
export function crossReads(ast: unknown): [string, string][] {
  const out: [string, string][] = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    const o = n as { k?: string; rel?: string; id?: string };
    if (o.k === "prop" && o.rel && o.id) out.push([o.rel, o.id]);
    for (const v of Object.values(n)) if (v && typeof v === "object") walk(v);
  };
  walk(ast);
  return out;
}

/**
 * Columns in other tables (or this one, through a self-relation) that read this table's `dirty` columns (null:
 * any) through a relation pointing here: rollups and relation formulas, grouped by the relation they read through.
 * ponytail: scans database_props for relations pointing here on each write; add an index on
 * (config->'relation'->>'databaseId') if workspaces grow past a few thousand columns.
 */
async function dependents(tx: Tx, tableId: string, dirty: Set<string> | null): Promise<{ relId: string; tableId: string; propIds: string[] }[]> {
  const rels = await tx
    .select({ id: databaseProps.id, tableId: databaseProps.databasePageId })
    .from(databaseProps)
    .where(and(eq(databaseProps.type, "relation"), sql`${databaseProps.config}->'relation'->>'databaseId' = ${tableId}`));
  if (!rels.length) return [];
  const readers = (await tx.select(propCols).from(databaseProps).where(and(inArray(databaseProps.databasePageId, [...new Set(rels.map((r) => r.tableId))]), inArray(databaseProps.type, ["rollup", "formula"])))) as Prop[];
  return rels
    .map((rel) => ({
      relId: rel.id,
      tableId: rel.tableId,
      propIds: readers
        .filter((p) =>
          isRollup(p)
            ? p.config.rollup!.relationPropId === rel.id && (!dirty || dirty.has(p.config.rollup!.targetPropId))
            : isFormula(p) && crossReads(p.config.formula!.ast).some(([r, c]) => r === rel.id && (!dirty || dirty.has(c))),
        )
        .map((p) => p.id),
    }))
    .filter((d) => d.propIds.length);
}

/** Links of `relIds` from `rowIds`, the live rows they point at and those tables' columns, as the engine reads them. */
async function loadRelCtx(tx: Tx, props: (Prop & { related?: Prop[] })[], relIds: string[], rowIds: string[]): Promise<RelCtx> {
  const links = rowIds.length
    ? await tx
        .select({ prop: rowLinks.propId, from: rowLinks.fromRowId, to: rowLinks.toRowId })
        .from(rowLinks)
        .where(and(inArray(rowLinks.propId, relIds), inArray(rowLinks.fromRowId, rowIds)))
        .orderBy(sql`${rowLinks.position} collate "C"`)
    : [];
  const toIds = [...new Set(links.map((l) => l.to))];
  const targets = new Map<string, Row>();
  for (let i = 0; i < toIds.length; i += CHUNK)
    for (const r of await tx.select(rowCols).from(pages).where(and(inArray(pages.id, toIds.slice(i, i + CHUNK)), isNull(pages.deletedAt)))) targets.set(r.id, toRow(r));
  const byKey = new Map<string, Row[]>();
  for (const l of links) {
    const t = targets.get(l.to);
    if (!t) continue;
    const k = `${l.prop}:${l.from}`;
    byKey.set(k, [...(byKey.get(k) ?? []), t]);
  }
  const relProps = new Map(props.filter((p) => p.type === "relation").map((p) => [p.id, p.related ?? []]));
  return { rows: (rel, row) => byKey.get(`${rel}:${row}`) ?? [], props: (rel) => relProps.get(rel) ?? [] };
}

/* ---------- 3C: rollups and cycles across tables (pure) ---------- */

const peopleNames = new WeakMap<object, Map<string, string>>();
const filters = new WeakMap<object, (r: Row) => boolean>();
/**
 * A rollup's value for one row from the rows its relation links to: the column's calculation (every CalcFn), on
 * the linked rows that pass its filter. show_original/show_unique give a list; earliest/latest a date.
 * ponytail: a filter on relative dates ("this month") is stored like any value and refreshes on the next write
 * that reaches the row, not at midnight; evaluate such rollups on read if that shows.
 */
export function rollupValue(p: Prop, linked: Row[], targetProps: Prop[], ctx: EngineCtx): unknown {
  const r = p.config.rollup!;
  const target = targetProps.find((x) => x.id === r.targetPropId);
  if (!target) return { error: "The rolled-up property no longer exists." };
  let names = peopleNames.get(ctx.people);
  if (!names) peopleNames.set(ctx.people, (names = new Map([...ctx.people].map(([id, u]) => [id, u.name]))));
  const vctx: ViewCtx = { me: "", timeZone: "Asia/Kolkata", weekStart: "monday", now: ctx.now, people: names };
  let rows = linked;
  if (r.filter && (r.filter as FilterGroup).children?.length) {
    let f = filters.get(r);
    if (!f) filters.set(r, (f = compileFilter(r.filter as FilterGroup, targetProps, vctx) as (row: Row) => boolean));
    rows = rows.filter(f);
  }
  if (r.fn === "show_original" || r.fn === "show_unique") {
    const vals = rows.map((row) => valueOf(row, target)).map((v) => (typeof v === "number" ? v : textOf(target, v, { people: ctx.people, now: ctx.now }))).filter((v) => v !== "");
    return (r.fn === "show_unique" ? [...new Set(vals)] : vals).slice(0, 500);
  }
  const v = calculate(r.fn, rows, target, vctx);
  return (r.fn === "earliest" || r.fn === "latest") && typeof v === "string" ? { type: "date", start: v, time: false } : v;
}

export type TableProps = Map<string, Prop[]>;
/**
 * A path from `start` back to itself through formulas, rollups and relation formulas, across tables: nodes are
 * "tableId/propId". `tables` holds the columns of every table reachable from the start (see reachableProps).
 */
export function findCrossCycle(tables: TableProps, start: { tableId: string; prop: Prop }): string[] | null {
  const key = (t: string, p: string) => `${t}/${p}`;
  const startKey = key(start.tableId, start.prop.id);
  const find = (t: string, id: string) => (id === start.prop.id && t === start.tableId ? start.prop : tables.get(t)?.find((p) => p.id === id));
  const targetOf = (t: string, relId: string) => find(t, relId)?.config?.relation?.databaseId;
  const edges = (t: string, p: Prop): [string, string][] => {
    if (p.type === "formula" && p.config?.formula?.ast) {
      const same = (p.config.formula.deps ?? []).map((d): [string, string] => [t, d]);
      const cross = crossReads(p.config.formula.ast).flatMap(([rel, c]): [string, string][] => (targetOf(t, rel) ? [[targetOf(t, rel)!, c]] : []));
      return [...same, ...cross];
    }
    if (p.type === "rollup" && p.config?.rollup) {
      const target = targetOf(t, p.config.rollup.relationPropId);
      return target ? [[target, p.config.rollup.targetPropId]] : [];
    }
    return [];
  };
  const seen = new Set<string>();
  const walk = (t: string, p: Prop, path: string[], depth: number): string[] | null => {
    for (const [nt, nid] of edges(t, p)) {
      const k = key(nt, nid);
      if (k === startKey) return [...path, k];
      if (seen.has(k) || depth >= MAX_HOPS * 10) continue;
      seen.add(k);
      const next = find(nt, nid);
      const found = next && walk(nt, next, [...path, k], depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(start.tableId, start.prop, [startKey], 0);
}

/** The columns of every table reachable from `tableId` through relations (at most 10 tables), for findCrossCycle. */
export async function reachableProps(tx: Tx, tableId: string, extra: Prop[] = []): Promise<TableProps> {
  const tables: TableProps = new Map();
  let frontier = [tableId];
  while (frontier.length && tables.size < MAX_HOPS) {
    const next: string[] = [];
    for (const t of frontier) {
      if (tables.has(t)) continue;
      const props = await loadProps(tx, t);
      tables.set(t, props);
      for (const p of t === tableId ? [...props, ...extra] : props) if (p.type === "relation" && p.config?.relation?.databaseId) next.push(p.config.relation.databaseId);
    }
    frontier = next.filter((t) => !tables.has(t));
  }
  return tables;
}

/** "Hours left › Total hours (Projects) › Hours left": a cycle path in the people's words. */
export function crossCycleMessage(tables: TableProps, path: string[], names: Map<string, string>, homeId: string, self: Prop): string {
  const label = (k: string) => {
    const [t, id] = k.split("/");
    const name = id === self.id && t === homeId ? self.name : (tables.get(t)?.find((p) => p.id === id)?.name ?? "a deleted property");
    return t === homeId ? name : `${name} (${names.get(t) || "another table"})`;
  };
  const shown = path.map(label);
  return `${shown[0]} reads itself through ${shown.slice(1, -1).join(", ")}: ${shown.join(" › ")}.`;
}

/**
 * Call after any write that creates a row or changes it outside setCell (a row made from a component, a page
 * created under a table, a title change): gives a new row its number and recomputes its formulas. A page that
 * isn't a table row is left alone, so callers can call it for any page.
 */
export async function rowWritten(tx: Tx, pageId: string) {
  const [row] = await tx
    .select({ id: pages.id, number: pages.rowNumber, parentId: pages.parentId, workspaceId: pages.workspaceId, parentKind: sql<string | null>`(select kind from pages p where p.id = ${pages.parentId})` })
    .from(pages)
    .where(eq(pages.id, pageId));
  if (!row?.parentId || row.parentKind !== "database") return;
  if (row.number === null) await tx.update(pages).set({ rowNumber: (await nextRowNumbers(tx, row.parentId, 1))[0] }).where(eq(pages.id, row.id));
  await recompute(tx, { id: row.parentId, workspaceId: row.workspaceId }, [row.id]);
}

/** Next free row numbers in a table (unique ID property), `n` of them. Call inside the inserting transaction. */
export async function nextRowNumbers(tx: Tx, databaseId: string, n: number): Promise<number[]> {
  const [r] = await tx.select({ max: sql<number | null>`max(${pages.rowNumber})` }).from(pages).where(eq(pages.parentId, databaseId));
  const start = (r?.max ?? 0) + 1;
  return Array.from({ length: n }, (_, i) => start + i);
}

/* ---------- bulk add rows from people (workspace-plan §2.2) ---------- */


export type ExistingRow = { person: string | null; month: string | null; props: Record<string, unknown>; createdAt: string };
export type PlannedRow = { title: string; personId: string; month: string | null; props: Record<string, unknown> };

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
/** First person id in a person cell (stored as id or id[]). */
const personOf = (v: unknown): string | null => (Array.isArray(v) ? (typeof v[0] === "string" ? v[0] : null) : typeof v === "string" ? v : null);
/** "YYYY-MM" of a date cell ("YYYY-MM-DD" or {start}). */
export const monthOf = (v: unknown): string | null => {
  const s = typeof v === "string" ? v : v && typeof v === "object" && "start" in v ? String((v as { start: unknown }).start) : null;
  return s && /^\d{4}-\d{2}/.test(s) ? s.slice(0, 7) : null;
};

/**
 * One row per person (or per person and month): title "<name> · Dec 2026", the person, the 1st of the month.
 * skipExisting drops a (person, month) pair that already has a row. copyFromPrevious copies the editable
 * cells of that person's latest earlier row (by month, then creation); formula and auto columns never.
 */
export function planPeopleRows(input: {
  people: { id: string; name: string }[];
  months: string[];
  props: Pick<Prop, "id" | "type">[];
  personPropId: string;
  monthPropId: string | null;
  existing: ExistingRow[];
  copyFromPrevious: boolean;
  skipExisting: boolean;
}): { rows: PlannedRow[]; skipped: number } {
  const months: (string | null)[] = input.monthPropId && input.months.length ? [...new Set(input.months)].sort() : [null];
  const copyIds = input.props.filter((p) => REGISTRY[p.type]?.editable && p.type !== "title" && p.id !== input.personPropId && p.id !== input.monthPropId).map((p) => p.id);
  const byPerson = new Map<string, ExistingRow[]>();
  for (const r of input.existing) if (r.person) byPerson.set(r.person, [...(byPerson.get(r.person) ?? []), r]);
  const seenPeople = new Set<string>();
  const rows: PlannedRow[] = [];
  let skipped = 0;
  for (const person of input.people) {
    if (seenPeople.has(person.id)) continue;
    seenPeople.add(person.id);
    const theirs = byPerson.get(person.id) ?? [];
    for (const month of months) {
      if (input.skipExisting && theirs.some((r) => (month === null ? true : r.month === month))) {
        skipped++;
        continue;
      }
      const props: Record<string, unknown> = {};
      if (input.copyFromPrevious) {
        const prev = theirs
          .filter((r) => month === null || (r.month !== null && r.month < month))
          .sort((a, b) => (b.month ?? "").localeCompare(a.month ?? "") || b.createdAt.localeCompare(a.createdAt))[0];
        if (prev) for (const id of copyIds) if (prev.props[id] !== undefined && prev.props[id] !== null) props[id] = prev.props[id];
      }
      props[input.personPropId] = [person.id];
      if (month && input.monthPropId) props[input.monthPropId] = `${month}-01`;
      rows.push({ title: month ? `${person.name} · ${monthLabel(month)}` : person.name, personId: person.id, month, props });
    }
  }
  return { rows, skipped };
}

/** Existing rows of a table as the planner needs them. */
export async function existingPeopleRows(tx: Tx, databaseId: string, personPropId: string, monthPropId: string | null): Promise<ExistingRow[]> {
  const rows = await tx.select({ props: pages.props, createdAt: pages.createdAt }).from(pages).where(and(eq(pages.parentId, databaseId), isNull(pages.deletedAt)));
  return rows.map((r) => ({ person: personOf(r.props?.[personPropId]), month: monthPropId ? monthOf(r.props?.[monthPropId]) : null, props: r.props ?? {}, createdAt: r.createdAt.toISOString() }));
}
