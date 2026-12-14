/*
 * Table engine (workspace-plan §3.3, package 1D): keeps pages.computed in step with pages.props.
 * - Graph: per table, formula columns and the columns they read (config.formula.deps). Evaluated in
 *   topological order; a column caught in a cycle gets an error value instead of a result.
 * - On a cell write (setCell, bulk add): recompute what is downstream of the changed column, for the changed
 *   rows, in the same transaction, and hand back {id, computed} for each touched row.
 * - Backfill (a formula is created or edited): every row, written in chunks of 1,000.
 * - Volatile formulas (now(), today()) are not stored: views evaluate them on read.
 * Pure parts (order, computeRow, planPeopleRows) take no database, so the node:test loads this file; no
 * "server-only" import for the same reason. Callers check access first.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { compile, evaluate, formulaConfig } from "@/lib/formula";
import type { DefConfig } from "@/lib/db-templates";
import { REGISTRY } from "@/lib/props/registry";
import type { Prop, PropConfig, Row } from "@/lib/props/types";
import type { db as Db } from "./db";
import { schema } from "./db";

const { pages, databaseProps, users } = schema;
type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0] | typeof Db;
export type Computed = Record<string, unknown>;
export type EngineCtx = { people: Map<string, { name: string; email: string }>; now: Date };

const isFormula = (p: Prop) => p.type === "formula" && Boolean(p.config?.formula?.ast) && !p.config.formula!.error;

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

/** The changed columns plus every formula that reads them, directly or through other formulas. */
export function downstream(props: Prop[], changed: string[]): Set<string> {
  const out = new Set(changed);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of props) if (isFormula(p) && !out.has(p.id) && p.config.formula!.deps.some((d) => out.has(d))) out.add(p.id), (grew = true);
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
  for (const p of order.order) {
    if (only && !only.has(p.id)) continue;
    if (vol.has(p.id) !== (mode === "volatile")) {
      if (mode === "store") delete computed[p.id];
      continue;
    }
    let v: unknown;
    try {
      v = evaluate(p.config.formula!.ast, { row: live, props, people: ctx.people, now: ctx.now });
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

/** A formula's stored config, compiled from its text against the table's columns (cycles through selfId are errors). */
export function compileFormula(text: string, props: (Pick<Prop, "id" | "name" | "type"> & { config?: PropConfig })[], selfId: string): NonNullable<PropConfig["formula"]> {
  return formulaConfig(compile(text, props as Prop[], { selfId }));
}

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

/** A table's columns with config, for the engine. */
export async function loadProps(tx: Tx, databaseId: string): Promise<Prop[]> {
  const rows = await tx
    .select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, options: databaseProps.options, config: databaseProps.config, description: databaseProps.description })
    .from(databaseProps)
    .where(eq(databaseProps.databasePageId, databaseId))
    .orderBy(sql`${databaseProps.position} collate "C"`);
  return rows as Prop[];
}

export async function engineCtx(tx: Tx, workspaceId: string): Promise<EngineCtx> {
  const people = await tx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.workspaceId, workspaceId));
  return { people: new Map(people.map((p) => [p.id, { name: p.name, email: p.email }])), now: new Date() };
}

const CHUNK = 1000;

/**
 * Recomputes stored formula results. `rowIds` null: every live row (backfill). `changed`: the columns that
 * changed (only what is downstream of them is evaluated); null: every formula. Writes only rows whose
 * computed value differs. Returns {id, computed} for every row it evaluated.
 */
export async function recompute(tx: Tx, database: { id: string; workspaceId: string }, rowIds: string[] | null, changed: string[] | null = null): Promise<{ id: string; computed: Computed }[]> {
  if (rowIds && !rowIds.length) return [];
  const props = await loadProps(tx, database.id);
  if (!props.some((p) => p.type === "formula")) return [];
  const only = changed ? downstream(props, changed) : undefined;
  if (only && ![...only].some((id) => props.find((p) => p.id === id)?.type === "formula")) return [];
  const [ctx, rows] = await Promise.all([
    engineCtx(tx, database.workspaceId),
    tx
      .select({ id: pages.id, title: pages.title, props: pages.props, computed: pages.computed, createdAt: pages.createdAt, createdBy: pages.createdBy, editedAt: pages.lastEditedAt, editedBy: pages.lastEditedBy, number: pages.rowNumber })
      .from(pages)
      .where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt), rowIds ? inArray(pages.id, rowIds) : undefined)),
  ]);
  const order = formulaOrder(props);
  const out: { id: string; computed: Computed; changed: boolean }[] = rows.map((r) => {
    const row: Row = {
      id: r.id,
      title: r.title,
      props: r.props ?? {},
      computed: r.computed ?? {},
      meta: { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: r.editedAt?.toISOString() ?? null, editedBy: r.editedBy, number: r.number },
    };
    const computed = computeRow(row, props, ctx, only, order);
    return { id: r.id, computed, changed: JSON.stringify(computed) !== JSON.stringify(r.computed ?? {}) };
  });
  const dirty = out.filter((r) => r.changed);
  for (let i = 0; i < dirty.length; i += CHUNK) {
    const part = dirty.slice(i, i + CHUNK);
    const values = sql.join(part.map((r) => sql`(${r.id}::uuid, ${JSON.stringify(r.computed)}::jsonb)`), sql`, `);
    await tx.execute(sql`update pages set computed = v.c from (values ${values}) as v(id, c) where pages.id = v.id`);
  }
  return out.map(({ id, computed }) => ({ id, computed }));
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
