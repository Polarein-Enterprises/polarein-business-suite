/* 7.9 the one row writer (docs/spec/7.9-build-plan.md section 4), used by webhooks, connectors and workflows. Loaded by the collab process: no "server-only" import. */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { generateKeyBetween } from "fractional-indexing";
import { atLeast } from "../../lib/access";
import { phoneTail, samePhone } from "../../lib/phone";
import { ACTOR_TYPES } from "../../lib/props/more";
import { coerce } from "../../lib/grid-clipboard";
import { hasOptionValues, optionIds } from "../../lib/props/option-names";
import { cleanValue, REGISTRY } from "../../lib/props/registry";
import type { Prop } from "../../lib/props/types";
import { accessNow } from "../access-sql";
import { db, schema } from "../db";
import { withWorkspace } from "../db/tenant";
import { hiddenPropIds } from "../hidden-props";
import { withoutOutsiders } from "../outsiders";
import { homeUnder } from "../page-tree";
import { loadProps, lockRows, MAX_ROWS, nextRowNumbers, recompute, sameTypes } from "../table-engine";
import type { ChangeSource } from "./events";

const { pages, users } = schema;
/** A test lowers this instead of making 50,000 rows. */
export const limits = { rows: MAX_ROWS };

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** `message` is a plain sentence that may be shown and logged: no values, no secrets. */
export class RowWriteError extends Error {
  override name = "RowWriteError";
}

export type WriteRowInput = {
  workspaceId: string;
  tableId: string;
  /** The person it is written as: must be active with edit on the table (accessNow), and only fields they may see are written. */
  actorId: string;
  source: ChangeSource;
  /** Absent: a new row. */
  rowId?: string;
  title?: string;
  /** Property id to cell value, checked with cleanValue. Absent ids are left alone. */
  values: Record<string, unknown>;
  /**
   * Without rowId: write to the live row of the table whose cell `propId` (or "title") equals `value`, else make one. Looked up
   * inside the transaction under pg_advisory_xact_lock on table and key, so two calls with a new key make one row.
   */
  key?: { propId: string; value: unknown };
  /**
   * Runs in the same transaction, after the write: save the step's result and queue the next, record the replay id, write the
   * connector log line (logEvent(line, tx)). A crash then repeats neither the row nor the record; a throw undoes both.
   */
  also?: (tx: Tx, result: { rowId: string; created: boolean }) => Promise<void>;
};

/**
 * One transaction. First lockRows (table-engine: the rule is the order page tree, rows, organisation, row), then
 * `select 1 from workspaces where id = … for key share`: `also` inserts rows that have a key to the organisation, and without
 * it they could deadlock with the Trash purge. Then access, hidden fields, cleanValue, set_config('pbs.change_source', JSON.stringify(source), true), the props
 * update, the row number of a new row, recompute, `also`. Throws RowWriteError; nothing is written then. A connector checks
 * connections.reach for the table before calling this.
 */
export async function writeRow(input: WriteRowInput): Promise<{ rowId: string; created: boolean }> {
  return withWorkspace(input.workspaceId, () => db.transaction((tx) => write(tx, input)));
}

const refuse = (message: string): never => {
  throw new RowWriteError(message);
};

/** A cell value as the column takes it: its type's rule, and no one from outside the organisation. */
async function clean(workspaceId: string, prop: Prop, value: unknown) {
  let out: unknown;
  try {
    out = cleanValue(prop, hasOptionValues(prop) ? optionIds(prop, value) : value);
  } catch (e) {
    return refuse(`${prop.name}: ${(e as Error).message}`);
  }
  return withoutOutsiders(workspaceId, prop.type, out);
}

/** Columns whose text a sender may space or capitalise differently for the same thing. */
const FOLDED = new Set(["title", "text", "email", "url", "phone"]);

/**
 * A value to match rows on, as the column would store what was sent: "1" is the number 1, an option may be given by name,
 * a date as typed, text without the space around it. Throws when the column can't take it, so it never makes a new row.
 */
function keyValue(prop: Prop, raw: unknown): unknown {
  if (FOLDED.has(prop.type)) return cleanValue(prop, String(raw ?? "").trim());
  if (hasOptionValues(prop)) return cleanValue(prop, optionIds(prop, raw));
  if (typeof raw !== "string") return cleanValue(prop, raw);
  const read = coerce(prop, raw);
  if (!read.ok) throw new Error(read.error);
  return read.value;
}

/**
 * The oldest live row of the table whose title, or cell, is `value` (already cleaned). Text matches whatever its capitals; a
 * phone number however it is typed (samePhone).
 */
async function findBy(tx: Tx, workspaceId: string, tableId: string, propId: string, value: unknown, type: string) {
  const tail = type === "phone" ? phoneTail(String(value)) : null;
  if (tail) {
    const rows = await tx
      .select({ id: pages.id, phone: sql<string>`${pages.props} ->> ${propId}::text` })
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), eq(pages.parentId, tableId), isNull(pages.deletedAt), sql`regexp_replace(${pages.props} ->> ${propId}::text, '[^0-9]', '', 'g') like ${`%${tail}%`}`))
      .orderBy(asc(pages.createdAt), asc(pages.id));
    return rows.find((r) => samePhone(r.phone, String(value)))?.id ?? null;
  }
  const match =
    type === "title"
      ? sql`lower(btrim(${pages.title})) = lower(${String(value)})`
      : FOLDED.has(type)
        ? sql`lower(btrim(${pages.props} ->> ${propId}::text)) = lower(${String(value)})`
        : sql`${pages.props} -> ${propId}::text = ${JSON.stringify(value)}::jsonb`;
  const [row] = await tx
    .select({ id: pages.id })
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), eq(pages.parentId, tableId), isNull(pages.deletedAt), match))
    .orderBy(asc(pages.createdAt), asc(pages.id))
    .limit(1);
  return row?.id ?? null;
}

/** The database can't store this character, so a sender that repeats the call would never get through. */
const unstorable = (v: unknown): boolean => (typeof v === "string" ? v.includes("\u0000") : !!v && typeof v === "object" && Object.values(v).some(unstorable));

async function write(tx: Tx, input: WriteRowInput) {
  const { workspaceId, tableId, actorId, source } = input;
  if (unstorable([input.title, input.values, input.key?.value])) refuse("The text holds a character that can't be stored (\\u0000).");
  await lockRows(tx, workspaceId);
  await tx.execute(sql`select 1 from workspaces where id = ${workspaceId} for key share`);

  const access = await accessNow((db as unknown as { $client: Sql }).$client, actorId, tableId);
  const [actor] = await tx.select({ workspaceId: users.workspaceId, role: users.role }).from(users).where(eq(users.id, actorId));
  const [table] = await tx.select({ kind: pages.kind, deletedAt: pages.deletedAt }).from(pages).where(and(eq(pages.id, tableId), eq(pages.workspaceId, workspaceId)));
  if (table?.kind !== "database" || table.deletedAt) refuse("That table no longer exists.");
  if (!access.personOk || actor?.workspaceId !== workspaceId || !access.level || !atLeast(access.level, "edit")) refuse("The person this runs as can no longer edit the table.");

  const props = await loadProps(tx, tableId);
  const hidden = await hiddenPropIds({ workspaceId, role: actor.role }, tableId);
  const byId = new Map(props.map((p) => [p.id, p]));
  const titleProp = props.find((p) => p.type === "title");
  const column = (id: string): Prop => {
    const p = byId.get(id);
    if (!p || hidden.has(id)) return refuse("A column this writes to no longer exists.");
    if (p.type === "relation" || p.type === "title" || ACTOR_TYPES.has(p.type) || !REGISTRY[p.type].editable) refuse(`${p.name} can't be filled in automatically.`);
    return p;
  };
  // The key first: it says how its own cell is read, and which row this is.
  let key: { propId: string; value: unknown; title: boolean; type: string } | undefined;
  if (input.key && !input.rowId) {
    const isTitle = input.key.propId === "title" || input.key.propId === titleProp?.id;
    const prop = isTitle ? undefined : column(input.key.propId);
    let value: unknown;
    if (isTitle) value = String(input.key.value ?? "").trim().slice(0, 500);
    else
      try {
        value = await withoutOutsiders(workspaceId, prop!.type, keyValue(prop!, input.key.value));
      } catch (e) {
        refuse(`${prop!.name}: ${(e as Error).message}`);
      }
    if (value === null || value === undefined || value === "") refuse("The value to match rows on is empty.");
    key = { propId: input.key.propId, value, title: isTitle, type: prop?.type ?? "title" };
  }
  const set: Record<string, unknown> = {};
  const clear: string[] = [];
  for (const [id, raw] of Object.entries(input.values)) {
    const p = column(id);
    const v = key?.propId === id ? key.value : await clean(workspaceId, p, raw);
    if (v === null || v === undefined) clear.push(id);
    else set[id] = v;
  }
  // Values were cleaned under the row lock, which column changes take too: this can't fail, and says so if that ever changes.
  await sameTypes(tx, Object.keys(set).map((id) => byId.get(id)!));
  let title = input.title?.slice(0, 500);

  let rowId = input.rowId;
  if (rowId) {
    const [row] = await tx.select({ parentId: pages.parentId, deletedAt: pages.deletedAt }).from(pages).where(and(eq(pages.id, rowId), eq(pages.workspaceId, workspaceId)));
    if (row?.parentId !== tableId || row.deletedAt) refuse("That row is no longer in the table.");
  } else if (key) {
    // One number typed two ways must take the same lock.
    const same = (key.type === "phone" && phoneTail(String(key.value))) || JSON.stringify(key.value).toLowerCase();
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`row-key:${tableId}:${key.propId}:${same}`}, 0))`);
    rowId = (await findBy(tx, workspaceId, tableId, key.propId, key.value, key.type)) ?? undefined;
    // A row found keeps its own spelling of the key; a new one holds it, so the next call finds it.
    if (rowId) {
      delete set[key.propId];
      if (key.title) title = undefined;
    } else if (key.title) title ??= String(key.value);
    else set[key.propId] = key.value;
  }

  await tx.execute(sql`select set_config('pbs.change_source', ${JSON.stringify({ kind: source.kind, id: source.id, label: source.label })}, true)`);
  const touched = { lastEditedBy: actorId, lastEditedAt: new Date(), updatedAt: new Date() };
  const created = !rowId;
  if (rowId) {
    if (title !== undefined || Object.keys(set).length || clear.length) {
      let props = sql`coalesce(${pages.props}, '{}'::jsonb) || ${JSON.stringify(set)}::jsonb`;
      for (const id of clear) props = sql`(${props}) - ${id}::text`;
      await tx.update(pages).set({ ...(title === undefined ? {} : { title }), props, lastEditedBy: touched.lastEditedBy, lastEditedAt: touched.lastEditedAt, updatedAt: touched.updatedAt }).where(eq(pages.id, rowId));
      await recompute(tx, { id: tableId, workspaceId }, [rowId], [...Object.keys(set), ...clear, ...(title !== undefined && titleProp ? [titleProp.id] : [])]);
    }
  } else {
    const [count] = [...(await tx.execute<{ n: number; last: string | null }>(sql`select count(*)::int as n, max(position collate "C") as last from pages where parent_id = ${tableId} and deleted_at is null`))];
    if (count.n >= limits.rows) refuse("The table is full.");
    const [rowNumber] = await nextRowNumbers(tx, tableId, 1);
    const [row] = await tx
      .insert(pages)
      .values({ workspaceId, ...(await homeUnder(tx, tableId)), parentId: tableId, title: title ?? "", props: set, position: generateKeyBetween(count.last, null), rowNumber, createdBy: actorId, ...touched })
      .returning({ id: pages.id });
    rowId = row.id;
    await recompute(tx, { id: tableId, workspaceId }, [rowId]);
  }
  await input.also?.(tx, { rowId, created });
  // Inside a caller's transaction the setting would outlive this write.
  await tx.execute(sql`select set_config('pbs.change_source', '', true)`);
  return { rowId, created };
}

/** The id of a live row of the table (in this organisation) whose cell `propId` (or "title") equals `value`, or null. Several: the oldest. To write by key, pass `key` to writeRow instead. */
export async function findRowByKey(workspaceId: string, tableId: string, propId: string, value: unknown): Promise<string | null> {
  return withWorkspace(workspaceId, () =>
    db.transaction(async (tx) => {
      const prop = (await loadProps(tx, tableId)).find((p) => p.id === propId);
      const isTitle = propId === "title" || prop?.type === "title";
      if (!isTitle && !prop) return null;
      let v: unknown;
      try {
        v = isTitle ? String(value ?? "").trim() : keyValue(prop!, value);
      } catch {
        return null;
      }
      return v === null || v === "" ? null : findBy(tx, workspaceId, tableId, propId, v, isTitle ? "title" : prop!.type);
    }),
  );
}
