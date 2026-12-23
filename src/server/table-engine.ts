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
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { principalLevels, type Level } from "@/lib/access";
import { compile, evaluate, formulaConfig } from "@/lib/formula";
import type { DefConfig } from "@/lib/db-templates";
import { REGISTRY, rollupCalcFn, textOf, valueOf } from "@/lib/props/registry";
import { withSources } from "@/lib/props/sources";
import type { Prop, PropConfig, Row } from "@/lib/props/types";
import { deriveTitle, isDerived, parseTemplate, primaryOf } from "@/lib/title";
import { calculate, compileFilter, type ViewCtx } from "@/lib/views/apply";
import type { FilterGroup } from "@/lib/views/spec";
import { AppError } from "./app-error";
import { autoSnapshot } from "./table-versions";
import { db, schema } from "./db";

const { pages, databaseProps, users, rowLinks, objectLinks, teamspaces, pageShares, workspaces } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;
export type Computed = Record<string, unknown>;
/**
 * Rows a relation links to from a row, and the columns of the table it points at (3C). `hidden`: how many linked
 * rows the viewer can't open (left out of `rows`), for a read on behalf of a person (C1).
 */
export type RelCtx = { rows(relPropId: string, rowId: string): Row[]; props(relPropId: string): Prop[]; hidden?(relPropId: string, rowId: string): number };
/** `deferred`: the columns evaluated on read, never stored (see onReadIds); default: the volatile formulas. */
export type EngineCtx = { people: Map<string, { name: string; email: string }>; now: Date; rel?: RelCtx; deferred?: Set<string>; /** The workspace's zone, for formulas and rollup filters. */ timeZone?: string };

const isFormula = (p: Prop) => p.type === "formula" && Boolean(p.config?.formula?.ast) && !p.config.formula!.error;
const isRollup = (p: Prop) => p.type === "rollup" && Boolean(p.config?.rollup?.relationPropId && p.config.rollup.targetPropId);
/** Columns of the same table a computed column reads: a formula's deps, a rollup's relation. */
const reads = (p: Prop): string[] => (isFormula(p) ? (p.config.formula!.deps ?? []) : isRollup(p) ? [p.config.rollup!.relationPropId] : []);
/** Relations a computed column reads other rows through: a rollup's relation; a formula's relation deps and current.prop() reads. */
export const crossRels = (p: Prop, props: Pick<Prop, "id" | "type">[]): string[] =>
  isRollup(p)
    ? [p.config.rollup!.relationPropId]
    : isFormula(p)
      ? [...new Set([...(p.config.formula!.deps ?? []).filter((d) => props.find((x) => x.id === d)?.type === "relation"), ...crossReads(p.config.formula!.ast).map(([r]) => r)])]
      : [];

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
  const vol = ctx.deferred ?? volatileIds(props);
  // C1: an on-read column never stays stored, even outside `only` (it may have turned on-read since it was stored).
  if (mode === "store") for (const id of vol) delete computed[id];
  // Rollups first (they read other rows only), then formulas, which may read them. Stored without links loaded: keep them.
  const rel = ctx.rel;
  for (const p of props) {
    if (!isRollup(p) || (only && !only.has(p.id))) continue;
    // TB-5 (9): its relation was deleted, so it shows an error whatever audience it reads for.
    if (!props.some((x) => x.id === p.config.rollup!.relationPropId && x.type === "relation")) {
      if (mode === "store") computed[p.id] = { error: "The relation this rollup reads was deleted." };
      continue;
    }
    if (vol.has(p.id) !== (mode === "volatile")) {
      if (mode === "store") delete computed[p.id];
      continue;
    }
    const relId = p.config.rollup!.relationPropId;
    // TB-6 (9): the source table is in Trash, so the rollup is paused and keeps its last value.
    if (p.config.rollup!.paused) continue;
    if (rel) {
      const out = rollupResult(p, rel.rows(relId, row.id), rel.props(relId), ctx, rel.hidden?.(relId, row.id));
      computed[p.id] = storable(out.value);
      // TB-6 (5): sum and average skip error cells; the cell says how many on hover.
      if (out.skipped) computed[`${p.id}:skipped`] = out.skipped;
      else delete computed[`${p.id}:skipped`];
    } else if (mode === "volatile") computed[p.id] = null;
  }
  for (const p of order.order) {
    if (only && !only.has(p.id)) continue;
    if (vol.has(p.id) !== (mode === "volatile")) {
      if (mode === "store") delete computed[p.id];
      continue;
    }
    let v: unknown;
    try {
      v = evaluate(p.config.formula!.ast, { row: live, props, people: ctx.people, now: ctx.now, tz: ctx.timeZone, ...(rel ? { related: (id: string) => rel.rows(id, row.id), relatedProps: (id: string) => rel.props(id) } : {}) });
    } catch (e) {
      v = { error: (e as Error).message };
    }
    computed[p.id] = storable(v);
  }
  // Results of columns that are no longer formulas don't linger.
  const formulaIds = new Set(props.filter((p) => p.type === "formula" || p.type === "rollup" || p.type === "subtable" || p.type === "status_history").map((p) => p.id));
  for (const k of Object.keys(computed)) if (!formulaIds.has(k.replace(/:skipped$/, ""))) delete computed[k]; // "<rollup id>:skipped" = error cells a rollup skipped
  return computed;
}

/** Rows with their volatile formulas (now/today) filled in. Rows without any are returned as is. Reads for a person use withOnRead. */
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
      return { ...p, config: { ...p.config, formula: { ...compileFormula(f.text, out, p.id), ...(f.format ? { format: f.format } : {}), ...(f.latex ? { latex: true } : {}) } } };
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
  const [ws] = await tx.select({ tz: sql<string | null>`${workspaces.settings} ->> 'workspace.timezone'` }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return { people: new Map(people.map((p) => [p.id, { name: p.name, email: p.email }])), now: new Date(), timeZone: ws?.tz || undefined };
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

/** PRD TB-1: a table holds at most this many rows. */
export const MAX_ROWS = 50_000;

/**
 * Writers of one organisation's table rows take turns, so a stored total is never computed from values another
 * transaction is about to change (TB-15) and two new rows never take the same number. Call it first in a
 * transaction that writes rows, before any row is locked: then no two writers can wait for each other. Held until
 * commit; taking it again is free.
 *
 * THE RULE (src/server/lock-order.test.ts reads the source for it): a transaction that writes rows — page rows, their
 * props/computed, row_links, row numbers — takes this lock before it writes or locks any row. Order of locks:
 * page-tree (lockAndFindLoop), then this one, then the workspaces row (`for key share` / the purge's `for update`),
 * then rows. So writeRow (7.9) must call lockRows first and only then `select ... from workspaces ... for key share`:
 * the trash purge holds this lock while it asks for that row `for update`.
 */
export async function lockRows(tx: Tx, workspaceId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`table-rows:${workspaceId}`}, 0))`);
}

/**
 * Values are cleaned before the lock. Call this after lockRows: if one of their columns was retyped or deleted meanwhile,
 * the write is refused, so a Number column never gets text.
 */
export async function sameTypes(tx: Tx, props: { id: string; name: string; type: string }[]) {
  if (!props.length) return;
  const now = new Map((await tx.select({ id: databaseProps.id, type: databaseProps.type }).from(databaseProps).where(inArray(databaseProps.id, props.map((p) => p.id)))).map((p) => [p.id, p.type as string]));
  const changed = props.find((p) => now.get(p.id) !== p.type);
  if (changed) throw new AppError("CONFLICT", `The column ${changed.name} just changed. Try again.`);
}

/**
 * A column change, a recalculation it causes, or a version restore rewrites rows without anybody editing them: no alerts,
 * webhooks or workflows for that (7.9). Call before the writes of such a transaction: the outbox trigger then makes no
 * "row updated" events until it ends. Rows that leave or come back still have theirs.
 */
export async function quietRows(tx: Tx) {
  await tx.execute(sql`select set_config('pbs.quiet', 'on', true)`);
}

/** Events held back while a table was being worked on were read with these columns half done: they are not judged on them. */
export async function forgetColumns(tx: Tx, tableId: string, columns: string[], cells: boolean) {
  for (const c of columns) {
    const cell = cells ? sql` #- array['props', ${c}::text]` : sql``;
    await tx.execute(sql`update outbox_events set before = before #- array['computed', ${c}::text]${cell}, after = after #- array['computed', ${c}::text]${cell} where done_at is null and table_id = ${tableId}`);
  }
}

/** Above this many rows, a change to a whole column runs in pieces so that others can write in between. */
export const BIG_TABLE_ROWS = 2000;
const PIECE = 500;

export async function isBigTable(tx: Tx, tableId: string) {
  return (await tx.select({ id: pages.id }).from(pages).where(eq(pages.parentId, tableId)).limit(1).offset(BIG_TABLE_ROWS)).length > 0;
}

/**
 * Runs `fn` over a table's rows, PIECE at a time, each piece a transaction of its own under the row lock. Rows added
 * meanwhile (a copy of one not yet done) are picked up too; `last` runs in the transaction that finds no more.
 */
export async function inRowPieces(database: { id: string; workspaceId: string }, fn: (tx: Tx, rowIds: string[]) => Promise<unknown>, last?: (tx: Tx) => Promise<unknown>) {
  const done = new Set<string>();
  const left = async (q: Tx) => (await q.select({ id: pages.id }).from(pages).where(eq(pages.parentId, database.id)).orderBy(pages.id)).flatMap((r) => (done.has(r.id) ? [] : [r.id]));
  let todo: string[] | null = await left(db);
  while (todo) {
    for (let i = 0; i < todo.length; i += PIECE) {
      const part = todo.slice(i, i + PIECE);
      await db.transaction(async (tx) => {
        await lockRows(tx, database.workspaceId);
        await fn(tx, part);
      });
      for (const id of part) done.add(id);
    }
    todo = await db.transaction(async (tx) => {
      await lockRows(tx, database.workspaceId);
      const more = await left(tx);
      if (more.length > PIECE) return more;
      if (more.length) await fn(tx, more);
      await last?.(tx);
      return null;
    });
  }
}

/**
 * Recomputes stored formula and rollup results. `rowIds` null: every live row (backfill). `changed`: the columns
 * that changed (only what is downstream of them is evaluated); null: everything. Writes only rows whose computed
 * value differs, then cascades to rows elsewhere whose rollups or relation formulas read what changed (3C).
 * Returns {id, computed} for every row it evaluated, here and in the tables the change reached.
 */
export async function recompute(tx: Tx, database: { id: string; workspaceId: string }, rowIds: string[] | null, changed: string[] | null = null, hops = 0): Promise<{ id: string; computed: Computed }[]> {
  if (rowIds && !rowIds.length) return [];
  // Backstop for callers that didn't take it first. Read committed: what follows sees every finished write.
  if (!hops) await lockRows(tx, database.workspaceId);
  const props = await loadProps(tx, database.id);
  const dirty = changed ? downstream(props, changed) : null;
  const todo = props.filter((p) => (isFormula(p) || isRollup(p)) && (!dirty || dirty.has(p.id)));
  let out: { id: string; computed: Computed }[] = [];
  if (todo.length) {
    const [ctx, recs, deferred] = await Promise.all([
      engineCtx(tx, database.workspaceId),
      tx.select(rowCols).from(pages).where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt), rowIds ? inArray(pages.id, rowIds) : undefined)),
      onReadIds(tx, database.id, props),
    ]);
    ctx.deferred = deferred;
    // Links only for the relations this run stores from: rollups' relations and relations that formulas read.
    const relIds = new Set(todo.filter((p) => !deferred.has(p.id)).flatMap((p) => crossRels(p, props)));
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
  await syncTitles(tx, database, props, rowIds, changed);
  await tableNotify(tx, database.id); // 7.2.15: every write path ends here; dependents notify in their own recursion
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

/**
 * Keeps pages.title in step with the table's title settings (src/lib/title.ts): a derived title (a non-text title
 * column, or a template) is recomputed for the rows touched. `changed` is the columns written (null: a new or
 * backfilled row); a write that touches no source column skips it, and autoFill false skips rows nobody edited.
 */
export async function syncTitles(tx: Tx, database: { id: string; workspaceId: string }, props: Prop[], rowIds: string[] | null, changed: string[] | null, force = false) {
  const primary = primaryOf(props);
  if (!primary || !isDerived(primary)) return;
  const cfg = primary.config?.title ?? {};
  if (!force) {
    if (cfg.autoFill === false && !changed) return;
    if (changed) {
      const sources = new Set([primary.id, ...(cfg.template ? parseTemplate(cfg.template).flatMap((x) => ("ref" in x ? [x.ref] : [])) : [])]);
      const dirty = downstream(props, changed);
      if (![...sources].some((id) => dirty.has(id))) return;
    }
  }
  const [ctx, recs] = await Promise.all([
    engineCtx(tx, database.workspaceId),
    tx.select(rowCols).from(pages).where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt), rowIds ? inArray(pages.id, rowIds) : undefined)),
  ]);
  const write = recs.map((r) => ({ id: r.id, title: deriveTitle(toRow(r), props, ctx), was: r.title })).filter((r): r is { id: string; title: string; was: string } => r.title !== null && r.title !== r.was);
  for (let i = 0; i < write.length; i += CHUNK) {
    const values = sql.join(write.slice(i, i + CHUNK).map((r) => sql`(${r.id}::uuid, ${r.title})`), sql`, `);
    await tx.execute(sql`update pages set title = v.t from (values ${values}) as v(id, t) where pages.id = v.id`);
  }
}

/** ponytail: a change reaches at most 10 tables deep; cycles are refused on save (findCrossCycle), this is the backstop. */
const MAX_HOPS = 10;

/** 7.2.15 (TB-15) channel every open screen listens on (src/server/table-stream.ts). */
export const TABLE_CHANNEL = "pbs_table";
/**
 * Pings every open screen showing the table to re-run its view. Payload is the table id only, never row data.
 * Inside a transaction Postgres sends it on commit (dropped on rollback) and folds repeats into one.
 */
export async function tableNotify(tx: Tx, tableId: string) {
  await tx.execute(sql`select pg_notify(${TABLE_CHANNEL}, ${tableId})`);
  await autoSnapshot(tx, tableId); // table history: at most one version per 5 minutes
}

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
            ? p.config.rollup!.relationPropId === rel.id && (!dirty || [p.config.rollup!.targetPropId, ...filterPropIds(p.config.rollup!.filter)].some((id) => dirty.has(id)))
            : isFormula(p) && crossReads(p.config.formula!.ast).some(([r, c]) => r === rel.id && (!dirty || dirty.has(c))),
        )
        .map((p) => p.id),
    }))
    .filter((d) => d.propIds.length);
}

export type LinkedRowMeta = { id: string; parentId: string | null; accessRestricted: boolean };
/**
 * Links of `relIds` from `rowIds`, the live rows they point at and those tables' columns, as the engine reads them.
 * `allowed` (a read for a person, C1): the linked rows they can open; the rest are only counted, as `hidden`.
 */
/** `keys`: the only values of the linked rows that will be read (linkedKeys), when that is known. */
async function loadRelCtx(tx: Tx, props: (Prop & { related?: Prop[] })[], relIds: string[], rowIds: string[], allowed?: (rows: LinkedRowMeta[]) => Promise<Set<string>>, keys?: string[] | null): Promise<RelCtx> {
  // Plain SQL here and for the rows below: thousands of links, and the query builder cost more than the reading.
  const list = (ids: string[]) => sql`(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)`;
  const links = rowIds.length
    ? [...(await tx.execute<{ prop: string; from: string; to: string }>(sql`
        select prop_id as "prop", from_row_id as "from", to_row_id as "to" from row_links
        where prop_id in ${list(relIds)} and from_row_id in ${list(rowIds)} order by position collate "C"`))]
    : [];
  const toIds = [...new Set(links.map((l) => l.to))];
  const targets = new Map<string, Row>();
  const metas: LinkedRowMeta[] = [];
  // A linked row can carry a long text per column: a rollup over thousands of them reads one or two.
  const only = (column: SQL) => (keys ? sql.join([sql`'{}'::jsonb`, ...keys.map((k) => sql`case when ${column} ? ${k} then jsonb_build_object(${k}::text, ${column} -> ${k}::text) else '{}'::jsonb end`)], sql` || `) : column);
  if (toIds.length) {
    const found = await tx.execute<Omit<RowRec, "createdAt" | "editedAt"> & { createdAt: string; editedAt: string | null; parentId: string | null; accessRestricted: boolean }>(sql`
      select id, title, ${only(sql`props`)} as props, ${only(sql`computed`)} as computed, created_at as "createdAt", created_by as "createdBy", last_edited_at as "editedAt", last_edited_by as "editedBy", row_number as "number",
             parent_id as "parentId", access_restricted as "accessRestricted"
      from pages where id in ${list(toIds)} and deleted_at is null`);
    for (const r of found) {
      targets.set(r.id, toRow({ ...r, createdAt: new Date(r.createdAt), editedAt: r.editedAt ? new Date(r.editedAt) : null }));
      metas.push({ id: r.id, parentId: r.parentId, accessRestricted: r.accessRestricted });
    }
  }
  const ok = allowed ? await allowed(metas) : null;
  const byKey = new Map<string, Row[]>();
  // Appended in place: copying the list per link took seconds for a cell with thousands.
  const add = (k: string, r: Row) => {
    const list = byKey.get(k);
    if (list) list.push(r);
    else byKey.set(k, [r]);
  };
  const hidden = new Map<string, number>();
  for (const l of links) {
    const t = targets.get(l.to);
    if (!t) continue;
    const k = `${l.prop}:${l.from}`;
    if (ok && !ok.has(t.id)) hidden.set(k, (hidden.get(k) ?? 0) + 1);
    else add(k, t);
  }
  // 7.2.5: teamspaces and people linked by a relation count as linked items (formulas can count them; rollups never read them).
  const objs = rowIds.length ? await tx.select().from(objectLinks).where(and(inArray(objectLinks.propId, relIds), inArray(objectLinks.fromRowId, rowIds))).orderBy(sql`${objectLinks.position} collate "C"`) : [];
  if (objs.length) {
    const tsNames = new Map((await tx.select({ id: teamspaces.id, name: teamspaces.name, v: teamspaces.visibility }).from(teamspaces).where(inArray(teamspaces.id, [...new Set(objs.flatMap((o) => (o.teamspaceId ? [o.teamspaceId] : [])))]))).map((t) => [t.id, t.v === "private" ? "" : t.name]));
    const uNames = new Map((await tx.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.active, true), inArray(users.id, [...new Set(objs.flatMap((o) => (o.userId ? [o.userId] : [])))])))).map((u) => [u.id, u.name]));
    for (const o of objs) {
      const id = (o.teamspaceId ?? o.userId)!;
      const title = o.teamspaceId ? tsNames.get(id) : uNames.get(id);
      if (title === undefined) continue;
      const k = `${o.propId}:${o.fromRowId}`;
      add(k, { id, title, props: {}, computed: {}, meta: { createdAt: o.createdAt.toISOString(), createdBy: o.createdBy, editedAt: null, editedBy: null, number: null } });
    }
  }
  const relProps = new Map(props.filter((p) => p.type === "relation").map((p) => [p.id, p.related ?? []]));
  return { rows: (rel, row) => byKey.get(`${rel}:${row}`) ?? [], props: (rel) => relProps.get(rel) ?? [], hidden: (rel, row) => hidden.get(`${rel}:${row}`) ?? 0 };
}

/* ---------- C1: values read across tables, kept from people who can't open the rows they come from ---------- */

/**
 * Whether someone who can open table `hostId` (or one of its rows) might not open table `targetId`. Conservative:
 * true unless both live in the same home, the target stops inheriting only if the host does too, every share on
 * the host's chain or its rows also exists on the target's chain, and no target row is marked restricted.
 * ponytail: compares principals, not people; a share made redundant by a teamspace role still counts as narrower.
 */
export async function narrowerAccess(tx: Tx, hostId: string, targetId: string): Promise<boolean> {
  type Node = { root: string; id: string; parent_id: string | null; kind: string; access_restricted: boolean; teamspace_id: string | null; owner_id: string | null };
  const chain = [
    ...(await tx.execute<Node>(sql`
      with recursive up as (
        select id as root, id, parent_id, kind, access_restricted, teamspace_id, owner_id, 0 as depth from pages where id in (${hostId}, ${targetId})
        union all
        select up.root, p.id, p.parent_id, p.kind, p.access_restricted, p.teamspace_id, p.owner_id, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
      ) select root, id, parent_id, kind, access_restricted, teamspace_id, owner_id from up order by root, depth`)),
  ];
  const host = chain.filter((c) => c.root === hostId);
  const target = chain.filter((c) => c.root === targetId);
  if (!host.length || !target.length) return true;
  if (host[0].teamspace_id !== target[0].teamspace_id || (!host[0].teamspace_id && host[0].owner_id !== target[0].owner_id)) return true;
  const [shares, [restrictedRow]] = await Promise.all([
    tx
      .select({ pageId: pageShares.pageId, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, teamId: pageShares.teamId, level: pageShares.level, workspaceWide: pageShares.workspaceWide, parentId: pages.parentId })
      .from(pageShares)
      .innerJoin(pages, eq(pages.id, pageShares.pageId))
      .where(or(inArray(pageShares.pageId, chain.map((c) => c.id)), and(eq(pages.parentId, hostId), isNull(pages.deletedAt)))),
    tx.select({ id: pages.id }).from(pages).where(and(eq(pages.parentId, targetId), eq(pages.accessRestricted, true), isNull(pages.deletedAt))).limit(1),
  ]);
  if (restrictedRow) return true;
  const principal = (s: { userId: string | null; teamspaceId: string | null; teamId: string | null; workspaceWide?: boolean }) => (s.workspaceWide ? "ws" : s.userId ? `user:${s.userId}` : s.teamId ? `team:${s.teamId}` : `ts:${s.teamspaceId}`);
  const levels = (nodes: Node[]) =>
    principalLevels(nodes.map((c, i) => ({ id: c.id, restricted: c.access_restricted, isRow: nodes[i + 1]?.kind === "database", shares: shares.filter((s) => s.pageId === c.id).map((s) => ({ principal: principal(s), level: s.level as Level })) })));
  const h = levels(host);
  const t = levels(target);
  if (t.cut && !h.cut) return true;
  const hostPrincipals = new Set([...h.grants.keys(), ...shares.filter((s) => s.parentId === hostId).map(principal)]);
  return [...hostPrincipals].some((p) => !t.grants.has(p));
}

/**
 * Columns of a table evaluated on read, never stored: volatile formulas, and rollups and formulas that read rows
 * through a relation to a table some viewers of this one can't open (narrowerAccess), with whatever reads them.
 */
export async function onReadIds(tx: Tx, tableId: string, props: Prop[]): Promise<Set<string>> {
  const readers = props.filter((p) => crossRels(p, props).length);
  const targetOf = (relId: string) => props.find((x) => x.id === relId)?.config?.relation?.databaseId;
  const narrow = new Map<string, boolean>();
  for (const t of new Set(readers.flatMap((p) => crossRels(p, props).map(targetOf)).filter((x): x is string => Boolean(x)))) narrow.set(t, await narrowerAccess(tx, tableId, t));
  const cross = readers.filter((p) => crossRels(p, props).some((r) => narrow.get(targetOf(r) ?? "") !== false)).map((p) => p.id);
  // A Sub-table's item count is read from its table on each read (server/subtable.ts), so formulas over it are too.
  return downstream(props, [...cross, ...props.filter((p) => (isFormula(p) && p.config.formula!.volatile) || p.type === "subtable" || p.type === "status_history" || p.type === "sla").map((p) => p.id)]);
}

/**
 * The values these columns read from the rows they link to: a rollup's target column, the columns its filter tests,
 * and what those are worked out from. Null (read everything) when one of them isn't simply stored, or a formula here
 * reads through a relation: that can read anything. `props` carry each relation's `related` columns (withRelated).
 */
function linkedKeys(columns: Prop[], props: (Prop & { related?: Prop[] })[]): string[] | null {
  if (columns.some((p) => isFormula(p) && crossRels(p, props).length)) return null;
  const keys = new Set<string>();
  const walk = (g?: FilterGroup) => g?.children.forEach((c) => ("children" in c ? walk(c) : keys.add(c.propId)));
  const all = new Set<string>();
  for (const p of columns.filter(isRollup)) {
    keys.clear();
    keys.add(p.config.rollup!.targetPropId);
    walk(p.config.rollup!.filter as FilterGroup | undefined);
    const related = props.find((x) => x.id === p.config.rollup!.relationPropId)?.related;
    const needed = related && withSources(keys, related);
    if (!needed) return null;
    for (const k of needed) all.add(k);
  }
  return [...all];
}

/**
 * Rows with every on-read column (onReadIds) filled in for one person: volatile formulas, and values read across
 * tables from only the linked rows `allowed` says they can open. Rows are returned as is when there is none.
 */
export async function withOnRead<R extends Row>(tx: Tx, tableId: string, rows: R[], props: Prop[], ctx: EngineCtx, allowed: (rows: LinkedRowMeta[]) => Promise<Set<string>>): Promise<R[]> {
  if (!rows.length) return rows;
  const deferred = await onReadIds(tx, tableId, props);
  if (!deferred.size) return rows;
  const relIds = [...new Set(props.filter((p) => deferred.has(p.id)).flatMap((p) => crossRels(p, props)))];
  const zone = ctx.timeZone ?? (await tx.select({ tz: sql<string | null>`${workspaces.settings} ->> 'workspace.timezone'` }).from(pages).innerJoin(workspaces, eq(workspaces.id, pages.workspaceId)).where(eq(pages.id, tableId)))[0]?.tz ?? undefined;
  const related = relIds.length ? await withRelated(tx, props) : props;
  const full: EngineCtx = { ...ctx, timeZone: zone, deferred, ...(relIds.length ? { rel: await loadRelCtx(tx, related, relIds, rows.map((r) => r.id), allowed, linkedKeys(props.filter((p) => deferred.has(p.id)), related)) } : {}) };
  const order = formulaOrder(props);
  return rows.map((r) => ({ ...r, computed: computeRow(r, props, full, undefined, order, "volatile") }));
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
export const rollupValue = (p: Prop, linked: Row[], targetProps: Prop[], ctx: EngineCtx, hidden = 0): unknown => rollupResult(p, linked, targetProps, ctx, hidden).value;

/** The linked rows that pass the rollup's filter (the ones it counts), and the context its calculation runs in. */
function counted(p: Prop, linked: Row[], targetProps: Prop[], ctx: EngineCtx) {
  const r = p.config.rollup!;
  let names = peopleNames.get(ctx.people);
  if (!names) peopleNames.set(ctx.people, (names = new Map([...ctx.people].map(([id, u]) => [id, u.name]))));
  const vctx: ViewCtx = { me: "", timeZone: ctx.timeZone ?? "Asia/Kolkata", weekStart: "monday", now: ctx.now, people: names };
  let rows = linked;
  if (r.filter && (r.filter as FilterGroup).children?.length) {
    let f = filters.get(r);
    if (!f) filters.set(r, (f = compileFilter(r.filter as FilterGroup, targetProps, vctx) as (row: Row) => boolean));
    rows = rows.filter(f);
  }
  return { rows, vctx };
}

/**
 * TB-6 (click a rollup cell): the linked rows a rollup counted for one row, with the value read from each.
 * `allowed` limits them to rows the person can open; the rest are only counted as `hidden`.
 */
export async function rollupBreakdown(tx: Tx, rowId: string, p: Prop, props: Prop[], ctx: EngineCtx, allowed: (rows: LinkedRowMeta[]) => Promise<Set<string>>) {
  const r = p.config.rollup!;
  const rel = await loadRelCtx(tx, await withRelated(tx, props), [r.relationPropId], [rowId], allowed);
  const targetProps = rel.props(r.relationPropId);
  const target = targetProps.find((x) => x.id === r.targetPropId);
  if (!target) return { items: [], hidden: 0, skipped: 0, target: null };
  const { rows } = counted(p, rel.rows(r.relationPropId, rowId), targetProps, ctx);
  const items = rows.slice(0, 200).map((row) => {
    const err = row.computed?.[target.id];
    return { id: row.id, title: row.title, value: isErr(err) ? "Error" : textOf(target, valueOf(row, target), { people: ctx.people, now: ctx.now }), error: isErr(err) };
  });
  return { items, total: rows.length, hidden: rel.hidden?.(r.relationPropId, rowId) ?? 0, skipped: rows.filter((row) => isErr(row.computed?.[target.id])).length, target: target.name };
}
/** The rollup's value, and how many linked cells held an error that a sum, average, min, max or median skipped. */
export function rollupResult(p: Prop, linked: Row[], targetProps: Prop[], ctx: EngineCtx, hidden = 0): { value: unknown; skipped: number } {
  const r = p.config.rollup!;
  const target = targetProps.find((x) => x.id === r.targetPropId);
  // TB-6 (9): a deleted property (its name was kept when it was deleted) turns the rollup to error and names it.
  if (!target) return { value: { error: `${r.gone?.[r.targetPropId] ?? "The property"} was deleted. Pick another property or delete this rollup.` }, skipped: 0 };
  const lost = filterPropIds(r.filter).find((id) => !targetProps.some((x) => x.id === id));
  if (lost) return { value: { error: `The filter reads ${r.gone?.[lost] ?? "a property"}, which was deleted. Edit the filter.` }, skipped: 0 };
  const { rows, vctx } = counted(p, linked, targetProps, ctx);
  if (r.fn === "show_original" || r.fn === "show_unique") {
    const vals: (string | number)[] = rows.map((row) => valueOf(row, target)).map((v) => (typeof v === "number" ? v : textOf(target, v, { people: ctx.people, now: ctx.now }))).filter((v) => v !== "");
    // Linked rows the viewer can't open show as the relation cell shows them (C1).
    if (hidden) vals.push(...Array<string>(r.fn === "show_unique" ? 1 : hidden).fill("Restricted row"));
    return { value: (r.fn === "show_unique" ? [...new Set(vals)] : vals).slice(0, 500), skipped: 0 };
  }
  const fn = rollupCalcFn(r.fn, target);
  const v = calculate(fn, rows, target, vctx);
  const skipped = SKIPS_ERRORS.has(fn) ? rows.filter((row) => isErr(row.computed?.[target.id])).length : 0;
  return { value: (fn === "earliest" || fn === "latest") && typeof v === "string" ? { type: "date", start: v, time: false } : v, skipped };
}
const SKIPS_ERRORS = new Set(["sum", "average", "median", "min", "max", "range", "earliest", "latest"]);
const isErr = (v: unknown) => typeof v === "object" && v !== null && "error" in v;

export type TableProps = Map<string, Prop[]>;
/** Every column a rollup's filter reads (TB-6 item 1: they belong in depends_on). */
export function filterPropIds(g: unknown): string[] {
  const kids = (g as { children?: unknown[] } | undefined)?.children;
  return kids ? kids.flatMap((c) => ((c as { children?: unknown }).children ? filterPropIds(c) : [(c as { propId: string }).propId])) : [];
}
/**
 * A path from `start` back to itself through formulas, rollups and relation formulas, across tables: nodes are
 * "tableId/propId". `tables` holds the columns of every table reachable from the start (see reachableProps).
 */
export function findCrossCycle(tables: TableProps, start: { tableId: string; prop: Prop }): string[] | null {
  const key = (t: string, p: string) => `${t}/${p}`;
  const startKey = key(start.tableId, start.prop.id);
  const { find, edges } = crossGraph(tables, start);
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

/** TB-6 (3): the longest chain of formulas and rollups the start column reads, across tables (call after findCrossCycle found no loop). */
export function crossDepth(tables: TableProps, start: { tableId: string; prop: Prop }): number {
  const { find, edges } = crossGraph(tables, start);
  const memo = new Map<string, number>();
  const depth = (t: string, p: Prop, open: Set<string>): number => {
    const k = `${t}/${p.id}`;
    if (memo.has(k)) return memo.get(k)!;
    if (open.has(k)) return 0;
    open.add(k);
    let best = 0;
    for (const [nt, nid] of edges(t, p)) {
      const next = find(nt, nid);
      if (next) best = Math.max(best, 1 + depth(nt, next, open));
    }
    open.delete(k);
    memo.set(k, best);
    return best;
  };
  return depth(start.tableId, start.prop, new Set());
}

function crossGraph(tables: TableProps, start: { tableId: string; prop: Prop }) {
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
      return target ? [p.config.rollup.targetPropId, ...filterPropIds(p.config.rollup.filter)].map((id): [string, string] => [target, id]) : [];
    }
    return [];
  };
  return { find, edges };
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
export function crossCycleMessage(tables: TableProps, path: string[], names: Map<string, string>, homeId: string, self: Prop, closed: Set<string> = new Set()): string {
  const label = (k: string) => {
    const [t, id] = k.split("/");
    if (t !== homeId && closed.has(t)) return "a column (another table)"; // a table the person can't open names nothing
    const name = id === self.id && t === homeId ? self.name : (tables.get(t)?.find((p) => p.id === id)?.name ?? "a deleted property");
    // `names` holds only the tables the person can open: of another table they learn nothing, not even a column's name.
    return t === homeId ? name : names.has(t) ? `${name} (${names.get(t) || "another table"})` : "another table";
  };
  const shown = path.map(label);
  return `${shown[0]} reads itself through ${shown.slice(1, -1).join(", ")}: ${shown.join(" › ")}.`;
}

/**
 * Call after any write that creates a row or changes it outside setCell (a row made from a component, a page
 * created under a table, a title change): gives a new row its number and recomputes its formulas. A page that
 * isn't a table row is left alone, so callers can call it for any page.
 */
export async function rowWritten(db: Tx, pageId: string) {
  // Its own transaction (a savepoint inside one), so the lock holds over the number and the recompute.
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: pages.id, number: pages.rowNumber, parentId: pages.parentId, workspaceId: pages.workspaceId, parentKind: sql<string | null>`(select kind from pages p where p.id = "pages"."parent_id")` })
      .from(pages)
      .where(eq(pages.id, pageId));
    if (!row?.parentId || row.parentKind !== "database") return;
    await lockRows(tx, row.workspaceId);
    if (row.number === null) await tx.update(pages).set({ rowNumber: (await nextRowNumbers(tx, row.parentId, 1, 1))[0] }).where(eq(pages.id, row.id));
    await recompute(tx, { id: row.parentId, workspaceId: row.workspaceId }, [row.id]);
  });
}

/** The ids among `pageIds` that are tables. */
export async function tablesAmong(tx: Tx, pageIds: string[]): Promise<string[]> {
  return pageIds.length ? (await tx.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, pageIds), eq(pages.kind, "database")))).map((r) => r.id) : [];
}

/**
 * TB-6 (9): rollups that read the tables `tableIds` (through a relation) are paused while a table is in Trash and
 * resume when it is back. Call before rowsChanged, which then leaves paused rollups with their last values.
 */
export async function setRollupsPaused(tx: Tx, tableIds: string[], paused: boolean) {
  if (!tableIds.length) return;
  const rels = await tx.select({ id: databaseProps.id }).from(databaseProps).where(and(eq(databaseProps.type, "relation"), inArray(sql`${databaseProps.config}->'relation'->>'databaseId'`, tableIds)));
  if (!rels.length) return;
  const rollups = await tx
    .select({ id: databaseProps.id, tableId: databaseProps.databasePageId, config: databaseProps.config })
    .from(databaseProps)
    .where(and(eq(databaseProps.type, "rollup"), inArray(sql`${databaseProps.config}->'rollup'->>'relationPropId'`, rels.map((r) => r.id))));
  for (const r of rollups) {
    const cfg = r.config as Prop["config"];
    if (Boolean(cfg.rollup?.paused) === paused) continue;
    const { paused: _, ...rest } = cfg.rollup!;
    await tx.update(databaseProps).set({ config: { ...cfg, rollup: paused ? { ...rest, paused: true } : rest } }).where(eq(databaseProps.id, r.id));
    await tableNotify(tx, r.tableId);
  }
}

/**
 * TB-6 (9): call before deleting a property. Rollups anywhere that read it (as the property or in their filter)
 * remember its name; call the returned function after the delete and they turn to error ("Budget was deleted").
 */
export async function rollupsLostProp(tx: Tx, prop: { id: string; name: string }): Promise<() => Promise<void>> {
  const readers = await tx
    .select({ id: databaseProps.id, tableId: databaseProps.databasePageId, config: databaseProps.config, workspaceId: pages.workspaceId })
    .from(databaseProps)
    .innerJoin(pages, eq(pages.id, databaseProps.databasePageId))
    .where(and(eq(databaseProps.type, "rollup"), sql`${databaseProps.config}::text like ${`%${prop.id}%`}`));
  const hit = readers.map((r) => ({ ...r, config: r.config as Prop["config"] })).filter((r) => r.config.rollup && (r.config.rollup.targetPropId === prop.id || filterPropIds(r.config.rollup.filter).includes(prop.id)));
  for (const r of hit) await tx.update(databaseProps).set({ config: { ...r.config, rollup: { ...r.config.rollup!, gone: { ...r.config.rollup!.gone, [prop.id]: prop.name } } } }).where(eq(databaseProps.id, r.id));
  return async () => {
    for (const r of hit) await recompute(tx, { id: r.tableId, workspaceId: r.workspaceId }, null, [r.id]);
  };
}

/**
 * H3: call after rows are trashed or restored, and before they're deleted for good (their links go with them):
 * recomputes each row that sits in a table, and every rollup or relation formula elsewhere that reads it.
 */
export async function rowsChanged(tx: Tx, rowIds: string[]) {
  const table = alias(pages, "t");
  const byTable = new Map<string, { workspaceId: string; ids: string[] }>();
  for (let i = 0; i < rowIds.length; i += CHUNK)
    for (const r of await tx
      .select({ id: pages.id, tableId: table.id, workspaceId: table.workspaceId })
      .from(pages)
      .innerJoin(table, and(eq(table.id, pages.parentId), eq(table.kind, "database")))
      .where(inArray(pages.id, rowIds.slice(i, i + CHUNK)))) {
      const t = byTable.get(r.tableId) ?? { workspaceId: r.workspaceId, ids: [] };
      t.ids.push(r.id);
      byTable.set(r.tableId, t);
    }
  for (const [id, t] of byTable) await recompute(tx, { id, workspaceId: t.workspaceId }, t.ids);
}

/**
 * `n` new row numbers in a table (unique ID property). Call inside the inserting transaction. pages.row_counter keeps
 * the last one handed out, so a number is never used twice, even after its row is deleted for good. Every new row
 * comes through here, so this is also where a full table refuses.
 */
/** `there`: how many of the `n` rows are already in the table (rowWritten numbers a row after making it). */
export async function nextRowNumbers(tx: Tx, databaseId: string, n: number, there = 0): Promise<number[]> {
  const [table] = await tx.select({ workspaceId: pages.workspaceId }).from(pages).where(eq(pages.id, databaseId));
  if (table) await lockRows(tx, table.workspaceId);
  const [live] = await tx.select({ n: sql<number>`count(*)::int` }).from(pages).where(and(eq(pages.parentId, databaseId), isNull(pages.deletedAt)));
  if (live.n - there + n > MAX_ROWS) throw new AppError("LIMIT", "This table is full.");
  // Raw SQL so the table page isn't marked as edited. greatest(): rows that came with numbers of their own (copy, restore).
  const [r] = await tx.execute<{ last: number }>(sql`
    update pages set row_counter = greatest(coalesce(row_counter, 0), (select coalesce(max(row_number), 0) from pages where parent_id = ${databaseId})) + ${n}
    where id = ${databaseId} returning row_counter as last`);
  return Array.from({ length: n }, (_, i) => Number(r.last) - n + 1 + i);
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

/** TB-7 (Preview on row): the formula `text` worked out on one row, reading through the relations the person can open. A read. */
export async function previewFormula(tx: Tx, rowId: string, selfId: string, text: string, ctx: EngineCtx, allowed: (rows: LinkedRowMeta[]) => Promise<Set<string>>, hidden: ReadonlySet<string> = new Set()) {
  const [rec] = await tx.select({ ...rowCols, parentId: pages.parentId }).from(pages).where(and(eq(pages.id, rowId), isNull(pages.deletedAt)));
  if (!rec?.parentId) return { error: "That row no longer exists." };
  // 7.6 AC-25: a column hidden from the person previewing is no column at all, here or through a relation.
  const props = (await loadProps(tx, rec.parentId)).filter((p) => !hidden.has(p.id));
  const c = compile(text, props, { selfId, related: relatedOf(props) });
  if (!c.ast) return { error: c.errors[0]?.message ?? "Type a formula." };
  if (crossReads(c.ast).some(([, target]) => hidden.has(target))) return { error: "That column no longer exists." };
  const relIds = [...new Set([...c.deps.filter((d) => props.find((x) => x.id === d)?.type === "relation"), ...crossReads(c.ast).map(([r]) => r)])];
  const rel = relIds.length ? await loadRelCtx(tx, props, relIds, [rowId], allowed) : undefined;
  const v = evaluate(c.ast, { row: toRow(rec), props, people: ctx.people, now: ctx.now, tz: ctx.timeZone, ...(rel ? { related: (id: string) => rel.rows(id, rowId), relatedProps: (id: string) => rel.props(id) } : {}) });
  return typeof v === "object" && v !== null && !Array.isArray(v) && "error" in v ? { error: (v as { error: string }).error } : { value: storable(v) };
}
