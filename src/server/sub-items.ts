/* TB-17: a table's sub-items are the self-relation marked parentItem (the child links its one parent). */
import { sql } from "drizzle-orm";
import { db } from "./db";

type Q = Pick<typeof db, "execute">;

/** The live rows nested under `rowIds` at any depth, without `rowIds` themselves. */
export async function subItemIds(q: Q, rowIds: string[]): Promise<string[]> {
  if (!rowIds.length) return [];
  const ids = sql.join(rowIds.map((id) => sql`${id}::uuid`), sql`, `);
  const found = await q.execute<{ id: string }>(sql`
    with recursive sub as (
      select id from pages where id in (${ids})
      union
      select c.id from sub
        join row_links l on l.to_row_id = sub.id
        join database_props d on d.id = l.prop_id and d.config->'relation'->>'parentItem' = 'true'
        join pages c on c.id = l.from_row_id and c.deleted_at is null
    ) select id from sub where id not in (${ids})`);
  return [...found].map((r) => r.id);
}

export const SUB_ITEM_LEVELS = 5;

/** How many rows the longest chain holds from `rowId` upwards (dir "up") or downwards, itself included. */
export async function chainLength(q: Q, parentPropId: string, rowId: string, dir: "up" | "down"): Promise<number> {
  const [next, at] = dir === "up" ? [sql`l.to_row_id`, sql`l.from_row_id`] : [sql`l.from_row_id`, sql`l.to_row_id`];
  const found = await q.execute<{ n: number }>(sql`
    with recursive walk as (
      select ${rowId}::uuid as id, 1 as d
      union
      select ${next}, walk.d + 1 from walk join row_links l on ${at} = walk.id and l.prop_id = ${parentPropId}
        join pages p on p.id = ${next} and p.deleted_at is null
      where walk.d <= ${SUB_ITEM_LEVELS}
    ) select max(d)::int as n from walk`);
  return Number([...found][0]?.n ?? 1);
}
