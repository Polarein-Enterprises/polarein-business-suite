/*
 * The key for a drop between two neighbours of one ordered list (pages under a parent, rows, columns, views, …).
 * Two items can hold the same key (made at the same moment, before positions were read under the lock), and nothing fits
 * between equal keys: they are first given keys of their own, in the order they were stored in, between the keys around
 * them, so the order of the list stays as it was. Call inside a transaction, after lockRows.
 */
import { sql, type SQL } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { db } from "./db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** `key` names the column that `beforeId`, `afterId` and `movingId` are values of (id, unless the list says otherwise). */
export type List = { table: string; key?: string; position?: string; where: SQL };

export async function keyForDrop(tx: Tx, list: List, beforeId: string | null | undefined, afterId: string | null | undefined, movingId?: string): Promise<string> {
  const table = sql.identifier(list.table);
  const key = sql.identifier(list.key ?? "id");
  const col = sql.identifier(list.position ?? "position");
  const near = [beforeId, afterId].filter((x): x is string => Boolean(x));
  const rows = near.length ? [...(await tx.execute<{ id: string; p: string }>(sql`select ${key} as id, ${col} as p from ${table} where ${list.where} and ${key} in (${sql.join(near.map((id) => sql`${id}::uuid`), sql`, `)})`))] : [];
  const at = (id: string | null | undefined) => rows.find((r) => r.id === id)?.p ?? null;
  let before = at(beforeId);
  let after = at(afterId);
  if (before !== null && after !== null && before >= after) {
    const others = movingId ? sql`${list.where} and ${key} <> ${movingId}::uuid` : list.where;
    const nextTo = async (from: string, side: "<" | ">") =>
      [...(await tx.execute<{ p: string }>(sql`select ${col} as p from ${table} where ${others} and ${col} collate "C" ${sql.raw(side)} ${from} order by ${col} collate "C" ${sql.raw(side === "<" ? "desc" : "asc")} limit 1`))][0]?.p ?? null;
    // The caller's view of the order is out of date (the neighbours have since moved apart): right after the first one.
    if (before > after) return generateKeyBetween(before, await nextTo(before, ">"));
    const tied = [...(await tx.execute<{ id: string }>(sql`select ${key} as id from ${table} where ${others} and ${col} = ${before} order by ctid`))].map((r) => r.id);
    // The person saw `beforeId` above `afterId`: keep it so, whatever order the two were stored in.
    const [i, j] = [tied.indexOf(beforeId!), tied.indexOf(afterId!)];
    if (i > j && j >= 0) tied.splice(i, 0, ...tied.splice(j, 1));
    const keys = generateNKeysBetween(await nextTo(before, "<"), await nextTo(before, ">"), tied.length);
    const given = JSON.stringify(tied.map((id, n) => ({ tied_id: id, k: keys[n] })));
    await tx.execute(sql`update ${table} set ${col} = given.k from jsonb_to_recordset(${given}::jsonb) as given(tied_id uuid, k text) where ${list.where} and ${key} = given.tied_id`);
    const now = new Map(tied.map((id, n) => [id, keys[n]]));
    before = now.get(beforeId!) ?? before;
    after = now.get(afterId!) ?? after;
  }
  return generateKeyBetween(before, after);
}
