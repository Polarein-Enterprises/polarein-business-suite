/*
 * PBS-7.2: the rest of a change to a whole column of a big table, done in pieces so others can write in between.
 * What is left to do is written on the table page (page_options.pending) in the same transaction as the change, so a
 * crash or restart loses nothing: collab picks it up (server/table-work.ts), and so does the next open of the table.
 * Every piece can be run again; work that keeps failing is set aside and its editors can retry it. No "server-only": collab loads it.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { AppError } from "./app-error";
import { translator } from "../i18n/translator";
import { localesFor } from "./recipient-words";
import { accessNow } from "./access-sql";
import { afterCommit, db, schema } from "./db";
import { downstream, forgetColumns, inRowPieces, isBigTable, loadProps, lockRows, quietRows, recompute, tableNotify } from "./table-engine";

const { databaseProps, notifications, pages, tableWorkValues, users } = schema;
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type Tx = Parameters<typeof recompute>[0];
type Table = { id: string; workspaceId: string };
export type TableWork =
  /** Formula and rollup columns still to be computed. */
  | { kind: "recompute"; columns: string[] }
  /** A deleted column's leftover values (its history entry is already saved). `version` names that entry. */
  | { kind: "strip"; prop: string; version?: string }
  /** Formula results to replace with the error of a deleted field. */
  | { kind: "stamp"; prop: string; message: string }
  /** A retyped column: each old value and what it becomes. A cell that holds no old value is already right. */
  | { kind: "retype"; prop: string; to: string; pairs: [unknown, unknown][]; version?: string };

/** An item as listed on the table page. A retype's pairs are in table_work_values, not here. */
type Item = (Exclude<TableWork, { kind: "retype" }> | Omit<Extract<TableWork, { kind: "retype" }>, "pairs">) & { id: string; tries?: number; failed?: boolean };

/** How often a piece may fail before its item is set aside for the table's editors to retry. */
const MAX_TRIES = 5;
export const STUCK = "An earlier change to this table didn't finish. Open the table and press Retry, or restore the version saved before that change from Page history.";
export type Updating = false | { state: "working" } | { state: "stuck"; version: string | null };
const BUSY = "An earlier change to this table is still being applied. Try again in a moment.";

const inIds = (ids: string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/** Call inside the transaction that makes the change. The work starts once it has committed. */
export async function addWork(tx: Tx, table: Table, work: TableWork) {
  const id = randomUUID();
  let listed: object = work;
  if (work.kind === "retype") {
    const { pairs, ...rest } = work;
    listed = rest;
    for (let i = 0; i < pairs.length; i += 500)
      await tx.insert(tableWorkValues).values(pairs.slice(i, i + 500).map(([was, becomes]) => ({ workspaceId: table.workspaceId, tableId: table.id, workId: id, was, becomes })));
  }
  const item = JSON.stringify([{ id, ...listed }]);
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

async function piece(tx: Tx, table: Table, work: Item, ids: string[]) {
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
    // Only the pairs these rows hold.
    // Materialised: each cell is hashed once, whatever order the planner picks for two tables it has no figures for yet.
    const pairs = await tx.execute<{ was: unknown; becomes: unknown }>(sql`
      with mine as materialized (
        select distinct md5((props -> ${work.prop}::text)::text) as h from pages where id in (${inIds(ids)}) and props ? ${work.prop}::text
      )
      select v.was, v.becomes from mine join table_work_values v on v.work_id = ${work.id} and md5(v.was::text) = mine.h`);
    await writeRetyped(tx, table, { ...work, pairs: [...pairs].map((r) => [r.was, r.becomes]) }, ids);
    await recompute(tx, table, ids, [work.prop]);
  }
}

/** The values a finished or set-aside item kept events back for are not judged (7.9). */
async function forgetItem(tx: Tx, table: Table, work: Item) {
  const columns = work.kind === "recompute" ? [...new Set([...work.columns, ...downstream(await loadProps(tx, table.id), work.columns)])] : [work.prop];
  await forgetColumns(tx, table.id, columns, work.kind === "retype" || work.kind === "strip");
}

/** A connection that went away, a lock or serialisation clash, a server restarting: nothing wrong with the work. */
function passing(e: unknown) {
  const code = String((e as { cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code ?? "");
  return /^(08|40|53|57|55P03|CONNECT|ECONN|EPIPE|ETIMEDOUT)/.test(code);
}

/** One more failed try. At MAX_TRIES the item is set aside, and the table's editors are told. True when set aside. */
async function failedOnce(table: Table, work: Item): Promise<boolean> {
  const aside = await db.transaction(async (tx) => {
    await lockRows(tx, table.workspaceId);
    const [row] = await tx.execute<{ list: Item[] | null }>(sql`select page_options -> 'pending' as list from pages where id = ${table.id} for no key update`);
    const item = row?.list?.find((x) => x.id === work.id);
    if (!item || item.failed) return false;
    item.tries = (item.tries ?? 0) + 1;
    item.failed = item.tries >= MAX_TRIES;
    await tx.execute(sql`update pages set page_options = jsonb_set(page_options, '{pending}', ${JSON.stringify(row.list)}::jsonb) where id = ${table.id}`);
    if (item.failed) await tableNotify(tx, table.id); // events keep waiting (automations/events.ts)
    return item.failed;
  });
  if (aside) await tellEditors(table, work.id).catch((e) => console.error("[table-work]", e));
  return aside;
}

async function tellEditors(table: Table, workId: string) {
  const version = await stuckVersion(table.id);
  const [page] = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, table.id));
  const people = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, table.workspaceId), eq(users.active, true), sql`${users.role} in ('owner','admin','member')`));
  const sql_ = (db as unknown as { $client: Parameters<typeof accessNow>[0] }).$client;
  const to: (typeof people)[number][] = [];
  for (const p of people) {
    const { level } = await accessNow(sql_, p.id, table.id);
    if (level === "edit" || level === "full") to.push(p);
  }
  if (!to.length) return;
  const locale = await localesFor(db, to.map((p) => p.id));
  await db
    .insert(notifications)
    .values(
      to.map((p) => {
        const t = translator(locale(p.id).language, "server.tableWork");
        return { workspaceId: table.workspaceId, userId: p.id, actorId: null, pageId: table.id, kind: "system" as const, sourceId: `tablework:${workId}`, detail: { subject: t(version ? "stuckRestore" : "stuck", { title: page?.title || t("untitled"), version: version ?? "" }), label: t("table") } };
      }),
    )
    .onConflictDoNothing();
}

/** The history entry saved before the change that was set aside: restoring it is the other way out. */
async function stuckVersion(tableId: string): Promise<string | null> {
  const [row] = await db.execute<{ v: string }>(sql`
    select x ->> 'version' as v from pages, jsonb_array_elements(page_options -> 'pending') x where pages.id = ${tableId} and x ->> 'failed' = 'true' and x ? 'version' limit 1`);
  return row?.v ?? null;
}

/**
 * The columns of a table whose values aren't final: an item of work names them, or they are worked out from one that is.
 * Clients, rules, workflows and events see nothing of them until it is done.
 */
export async function unsettledColumns(tableId: string, q: Tx | typeof db = db): Promise<Set<string>> {
  const [row] = await q.execute<{ list: Item[] | null }>(sql`select page_options -> 'pending' as list from pages where id = ${tableId} and page_options ? 'pending'`);
  const direct = (row?.list ?? []).flatMap((w) => (w.kind === "recompute" ? w.columns : [w.prop]));
  if (!direct.length) return new Set();
  return new Set([...direct, ...downstream(await loadProps(q as Tx, tableId), direct)]);
}

const running = new Map<string, Promise<void>>();

/**
 * Does everything a table still has to do, except items set aside. Returns when nothing else is left; throws if a piece
 * fails (it stays listed, to be tried again).
 */
export async function finishTableWork(table: Table): Promise<void> {
  while (running.has(table.id)) await running.get(table.id)!.catch(() => {});
  const run = (async () => {
    for (;;) {
      const [row] = await db.execute<{ work: Item | null }>(sql`
        select x.item as work from pages, jsonb_array_elements(page_options -> 'pending') with ordinality x(item, n)
        where pages.id = ${table.id} and x.item ->> 'failed' is distinct from 'true' order by x.n limit 1`);
      const work = row?.work;
      if (!work) return;
      try {
        await inRowPieces(
          table,
          async (tx, ids) => {
            await quietRows(tx); // 7.9: nobody edits these rows
            await piece(tx, table, work, ids);
          },
          async (tx) => {
            // Crossed off under the row lock and the page's own, so an item added meanwhile is never written over.
            await tx.execute(sql`select 1 from pages where id = ${table.id} for no key update`);
            await forgetItem(tx, table, work);
            await tx.execute(sql`delete from table_work_values where work_id = ${work.id}`);
            await tx.execute(sql`
              update pages p set page_options = case when rest.list is null then p.page_options - 'pending' else jsonb_set(p.page_options, '{pending}', rest.list) end
              from (select jsonb_agg(x.item order by x.n) as list from pages, jsonb_array_elements(page_options -> 'pending') with ordinality x(item, n) where pages.id = ${table.id} and x.item ->> 'id' <> ${work.id}) rest
              where p.id = ${table.id} and p.page_options ? 'pending'`);
          },
        );
      } catch (e) {
        if (passing(e) || !(await failedOnce(table, work))) throw e;
        console.error("[table-work] set aside", table.id, work.id, e);
      }
      await tableNotify(db, table.id); // open screens show the finished values
    }
  })().finally(() => running.delete(table.id));
  running.set(table.id, run);
  return run;
}

/** The table and the tables its relations read, those with work left: its values are not final while any has. */
async function unfinished(tableId: string): Promise<(Table & { stuck: boolean })[]> {
  const rels = await db.select({ config: databaseProps.config }).from(databaseProps).where(and(eq(databaseProps.databasePageId, tableId), eq(databaseProps.type, "relation")));
  const ids = [tableId, ...rels.flatMap((r) => (r.config as { relation?: { databaseId?: string } })?.relation?.databaseId ?? [])];
  return db
    .select({ id: pages.id, workspaceId: pages.workspaceId, stuck: sql<boolean>`jsonb_path_exists(${pages.pageOptions}, '$.pending[*] ? (@.failed == true)')` })
    .from(pages)
    .where(and(inArray(pages.id, ids), sql`${pages.pageOptions} ? 'pending'`));
}

/** For a screen: whether the table is still being updated or has stopped, and gets on with it in the background. */
export async function tableUpdating(tableId: string): Promise<Updating> {
  const left = await unfinished(tableId);
  for (const t of left) void finishTableWork(t).catch((e) => console.error("[table-work]", e));
  if (!left.length) return false;
  const stuck = left.find((t) => t.stuck);
  return stuck ? { state: "stuck", version: await stuckVersion(stuck.id) } : { state: "working" };
}

/**
 * Before values leave the app (export, API) or a column changes again: finish first, so nothing half-converted gets out.
 * What can't be finished is said in plain words.
 */
export async function settleTable(tableId: string, { discarding = false } = {}) {
  try {
    for (const t of await unfinished(tableId)) await finishTableWork(t);
  } catch (e) {
    console.error("[table-work]", e);
    throw new AppError("CONFLICT", BUSY);
  }
  // A restore writes every value of its table anew, so that table's set-aside work goes with it.
  if ((await unfinished(tableId)).some((t) => t.stuck && !(discarding && t.id === tableId))) throw new AppError("CONFLICT", STUCK);
}

/** The table's editors ask for what was set aside to be tried again. */
export async function retryWork(table: Table) {
  await db.transaction(async (tx) => {
    await lockRows(tx, table.workspaceId);
    await tx.execute(sql`
      update pages set page_options = jsonb_set(page_options, '{pending}', (select jsonb_agg(x.item - 'failed' - 'tries' order by x.n) from jsonb_array_elements(page_options -> 'pending') with ordinality x(item, n)))
      where id = ${table.id} and page_options ? 'pending'`);
    await tableNotify(tx, table.id);
  });
  await finishTableWork(table).catch((e) => console.error("[table-work]", e));
}

const AGAIN = Symbol("work was added meanwhile");

/** Drops a table's set-aside work, for a restore that replaces every value in the same transaction. */
async function discard(tx: DbTx, tableId: string) {
  const [row] = await tx.execute<{ list: Item[] | null }>(sql`select page_options -> 'pending' as list from pages where id = ${tableId} and page_options ? 'pending' for no key update`);
  for (const work of row?.list ?? []) {
    await forgetItem(tx, { id: tableId, workspaceId: "" }, work); // events held back are not judged on values from before the restore
    await tx.execute(sql`delete from table_work_values where work_id = ${work.id}`);
  }
  await tx.execute(sql`update pages set page_options = page_options - 'pending' where id = ${tableId} and page_options ? 'pending'`);
}

/**
 * THE RULE (src/server/column-changes.test.ts reads the source for it): a change to a table's column definitions waits for
 * unfinished work, or values half converted become permanent. Runs `fn` in a transaction under the row lock, once the
 * named tables have nothing left to do; rows it rewrites are nobody's edit (7.9).
 */
export async function changeColumns<T>(tableIds: string[], workspaceId: string, fn: (tx: DbTx) => Promise<T>, { discardStuck = false } = {}): Promise<T> {
  for (;;) {
    for (const id of tableIds) await settleTable(id, { discarding: discardStuck });
    const out = await db.transaction(async (tx) => {
      await lockRows(tx, workspaceId);
      // Someone else added work between the two: finish it first.
      const busy = discardStuck ? sql`jsonb_path_exists(${pages.pageOptions}, '$.pending[*] ? (!(@.failed == true))')` : sql`${pages.pageOptions} ? 'pending'`;
      if ((await tx.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, tableIds), busy)).limit(1)).length) return AGAIN;
      if (discardStuck) for (const id of tableIds) await discard(tx, id);
      await quietRows(tx);
      const result = await fn(tx);
      // Inside a caller's transaction the setting would outlive the change.
      await tx.execute(sql`select set_config('pbs.quiet', '', true)`);
      return result;
    });
    if (out !== AGAIN) return out as T;
  }
}

/** Every formula or rollup column just added or changed. A big table is computed after the change commits, in pieces. */
export async function recomputeColumns(tx: Tx, table: Table, columns: string[]) {
  if (await isBigTable(tx, table.id)) return addWork(tx, table, { kind: "recompute", columns });
  await recompute(tx, table, null, columns);
}
