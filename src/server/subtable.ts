import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Prop, Row } from "@/lib/props/types";
import { resolveSubtable, subtableStats, type SubtableValue } from "@/lib/subtable";
import { db, schema } from "./db";

const { pages, databaseProps } = schema;

/** Inline databases (hidden `database` pages with props.inline) directly under each of `pageIds`. */
export async function inlineChildren(pageIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!pageIds.length) return out;
  const kids = await db
    .select({ id: pages.id, parentId: pages.parentId })
    .from(pages)
    .where(and(inArray(pages.parentId, pageIds), eq(pages.kind, "database"), isNull(pages.deletedAt), sql`${pages.props}->>'inline' = 'true'`))
    .orderBy(pages.createdAt);
  for (const k of kids) out.set(k.parentId!, [...(out.get(k.parentId!) ?? []), k.id]);
  return out;
}

/**
 * Fills row.computed[propId] = SubtableValue (item count, progress, the table's id) for every Sub-table column, read from
 * each row's own table on every read, never stored. ponytail: loads the items of every table shown (their props only);
 * keep a count on the table page if a sub-table ever holds thousands of rows.
 */
export async function attachSubtables<R extends Pick<Row, "id" | "props" | "computed">>(rows: R[], props: Pick<Prop, "id" | "type">[], hiddenFor: () => Promise<Set<string>>): Promise<R[]> {
  const subs = props.filter((p) => p.type === "subtable");
  if (!subs.length || !rows.length) return rows;
  const kids = await inlineChildren(rows.map((r) => r.id));
  const dbOf = (r: R, propId: string) => {
    const c = kids.get(r.id) ?? [];
    if (!c.length) return null;
    return resolveSubtable(r.props?.[propId], subs.map((p) => r.props?.[p.id]), c);
  };
  const dbIds = [...new Set(rows.flatMap((r) => subs.map((p) => dbOf(r, p.id)).filter((x): x is string => Boolean(x))))];
  const stats = new Map<string, Pick<SubtableValue, "n" | "done" | "total">>();
  if (dbIds.length) {
    const [cols, items] = await Promise.all([
      db.select({ id: databaseProps.id, db: databaseProps.databasePageId, type: databaseProps.type, options: databaseProps.options }).from(databaseProps).where(inArray(databaseProps.databasePageId, dbIds)),
      db.select({ db: pages.parentId, props: pages.props }).from(pages).where(and(inArray(pages.parentId, dbIds), isNull(pages.deletedAt))),
    ]);
    // AC-25: when the column that would be counted is hidden from the reader, there is no progress to show, only the count.
    const hidden = await hiddenFor();
    for (const id of dbIds) {
      const mine = cols.filter((c) => c.db === id) as unknown as Prop[];
      const counted = mine.find((c) => c.type === "checkbox") ?? mine.find((c) => c.type === "status");
      const rows = items.filter((i) => i.db === id);
      stats.set(id, counted && hidden.has(counted.id) ? { n: rows.length, done: 0, total: 0 } : subtableStats(mine, rows));
    }
  }
  return rows.map((r) => {
    const add: Record<string, SubtableValue> = {};
    for (const p of subs) {
      const id = dbOf(r, p.id);
      if (id) add[p.id] = { ...stats.get(id)!, db: id };
    }
    return Object.keys(add).length ? { ...r, computed: { ...r.computed, ...add } } : r;
  });
}
