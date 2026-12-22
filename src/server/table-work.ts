/*
 * PBS-7.2: the rest of a change to a whole column of a big table, done in pieces so others can write in between.
 * What is left to do is written on the table page (page_options.pending) in the same transaction as the change, so a
 * crash or restart loses nothing: collab picks it up (server/table-work.ts), and so does the next open of the table.
 * Every piece can be run again. No "server-only": collab loads it.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterCommit, db, schema } from "./db";
import { inRowPieces, isBigTable, recompute, tableNotify } from "./table-engine";

const { databaseProps, pages } = schema;

type Tx = Parameters<typeof recompute>[0];
type Table = { id: string; workspaceId: string };
export type TableWork =
  /** Formula and rollup columns still to be computed. */
  | { kind: "recompute"; columns: string[] }
  /** A deleted column's leftover values (its history entry is already saved). */
  | { kind: "strip"; prop: string }
  /** Formula results to replace with the error of a deleted field. */
  | { kind: "stamp"; prop: string; message: string }
  /** A retyped column: each old value and what it becomes. A cell that holds no old value is already right. */
  | { kind: "retype"; prop: string; to: string; pairs: [unknown, unknown][] };

const inIds = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/** Call inside the transaction that makes the change. The work starts once it has committed. */
export async function addWork(tx: Tx, table: Table, work: TableWork) {
  const item = JSON.stringify([{ id: randomUUID(), ...work }]);
  await tx.execute(sql`update pages set page_options = jsonb_set(page_options, '{pending}', coalesce(page_options->'pending', '[]'::jsonb) || ${item}::jsonb) where id = ${table.id}`);
  await afterCommit(() => finishTableWork(table).catch((e) => console.error("[table-work]", e))); // left for the next try
}

/** Retype: write the new values of `ids` where the old one is still there, and compute what reads them. */
export async function writeRetyped(tx: Tx, table: Table, work: Extract<TableWork, { kind: "retype" }>, ids: string[]) {
  const map = new Map(work.pairs.map(([was, v]) => [JSON.stringify(was), v]));
  const rows = await tx.execute<{ id: string; v: unknown }>(sql`select id, props->${work.prop}::text as v from pages where id in (${inIds(ids)}) and props ? ${work.prop}::text`);
  const part = [...rows].flatMap((r) => {
    const key = JSON.stringify(r.v);
    return map.has(key) ? [{ id: r.id, v: map.get(key) ?? null }] : [];
  });
  if (part.length)
    await tx.execute(sql`
      update pages p set props = case when x.v is null or x.v = 'null' then p.props - ${work.prop}::text else p.props || jsonb_build_object(${work.prop}::text, x.v) end
      from jsonb_to_recordset(${JSON.stringify(part)}::jsonb) as x(id uuid, v jsonb) where p.id = x.id`);
  await tx.execute(sql`update pages set computed = computed - ${work.prop}::text where id in (${inIds(ids)}) and computed ? ${work.prop}::text`);
}

async function piece(tx: Tx, table: Table, work: TableWork, ids: string[]) {
  if (work.kind === "recompute") return void (await recompute(tx, table, ids, work.columns));
  const [prop] = await tx.select({ type: databaseProps.type, config: databaseProps.config }).from(databaseProps).where(eq(databaseProps.id, work.prop));
  if (work.kind === "strip") {
    if (prop) return; // the field was brought back: its values are wanted
    await tx.execute(sql`update pages set props = props - ${work.prop}::text where id in (${inIds(ids)}) and props ? ${work.prop}::text`);
    await tx.execute(sql`update pages set computed = computed - ${work.prop}::text where id in (${inIds(ids)}) and computed ? ${work.prop}::text`);
  } else if (work.kind === "stamp") {
    if ((prop?.config as { formula?: { error?: string } } | undefined)?.formula?.error !== work.message) return;
    await tx.execute(sql`update pages set computed = coalesce(computed, '{}'::jsonb) || jsonb_build_object(${work.prop}::text, jsonb_build_object('error', ${work.message}::text)) where id in (${inIds(ids)}) and deleted_at is null`);
  } else {
    if (prop?.type !== work.to) return; // gone, or changed again since
    await writeRetyped(tx, table, work, ids);
    await recompute(tx, table, ids, [work.prop]);
  }
}

const running = new Map<string, Promise<void>>();

/** Does everything a table still has to do. Returns when nothing is left; throws if a piece fails (it stays listed). */
export async function finishTableWork(table: Table): Promise<void> {
  while (running.has(table.id)) await running.get(table.id)!.catch(() => {});
  const run = (async () => {
    for (;;) {
      const [row] = await db.execute<{ work: (TableWork & { id: string }) | null }>(sql`select page_options->'pending'->0 as work from pages where id = ${table.id}`);
      const work = row?.work;
      if (!work) return;
      await inRowPieces(table, (tx, ids) => piece(tx, table, work, ids));
      await db.execute(sql`
        update pages p set page_options = case when rest.list is null then p.page_options - 'pending' else jsonb_set(p.page_options, '{pending}', rest.list) end
        from (select jsonb_agg(x) as list from pages, jsonb_array_elements(page_options->'pending') x where pages.id = ${table.id} and x->>'id' <> ${work.id}) rest
        where p.id = ${table.id} and p.page_options ? 'pending'`);
      await tableNotify(db, table.id); // open screens show the finished values
    }
  })().finally(() => running.delete(table.id));
  running.set(table.id, run);
  return run;
}

/** The table and the tables its relations read, those with work left: its values are not final while any has. */
export async function unfinished(tableId: string): Promise<Table[]> {
  const rels = await db.select({ config: databaseProps.config }).from(databaseProps).where(and(eq(databaseProps.databasePageId, tableId), eq(databaseProps.type, "relation")));
  const ids = [tableId, ...rels.flatMap((r) => (r.config as { relation?: { databaseId?: string } })?.relation?.databaseId ?? [])];
  return db.select({ id: pages.id, workspaceId: pages.workspaceId }).from(pages).where(and(inArray(pages.id, ids), sql`${pages.pageOptions} ? 'pending'`));
}

/** For a screen: says whether the table is still being updated, and gets on with it in the background. */
export async function tableUpdating(tableId: string): Promise<boolean> {
  const left = await unfinished(tableId);
  for (const t of left) void finishTableWork(t).catch((e) => console.error("[table-work]", e));
  return left.length > 0;
}

/** Before values leave the app (export, API) or a column changes again: finish first, so nothing half-converted gets out. */
export async function settleTable(tableId: string) {
  for (const t of await unfinished(tableId)) await finishTableWork(t);
}

/** Every formula or rollup column just added or changed. A big table is computed after the change commits, in pieces. */
export async function recomputeColumns(tx: Tx, table: Table, columns: string[]) {
  if (await isBigTable(tx, table.id)) return addWork(tx, table, { kind: "recompute", columns });
  await recompute(tx, table, null, columns);
}
