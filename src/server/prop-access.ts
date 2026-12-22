/*
 * Who may change what on a table: the schema (rename, icon, retype, delete a property) is editing the database page;
 * a cell is editing its row (a row follows the table's access unless it has its own). Kept apart from the "use server"
 * actions so the rules can be tested with a given user.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import type { Prop } from "@/lib/db-props";
import type { OrgRole } from "@/lib/org";
import type { PropConfig } from "@/lib/props/types";
import { db, schema } from "./db";
import { hiddenPropIds, readsOf } from "./hidden-props";
import { AppError, requirePage } from "./pages";
import type { CurrentUser } from "./session";

const uuid = z.uuid();

/** Which of these ids are users of another organisation. An id that is nobody's is not listed, so it stays as before. */
export async function outsiders(workspaceId: string, ids: unknown[]): Promise<Set<string>> {
  const given = ids.filter((x): x is string => uuid.safeParse(x).success);
  if (!given.length) return new Set();
  const found = await db.select({ id: schema.users.id }).from(schema.users).where(and(inArray(schema.users.id, given), ne(schema.users.workspaceId, workspaceId)));
  return new Set(found.map((u) => u.id));
}

/** A cleaned person value without other organisations' users; null when none is left. Other columns pass through. */
export async function withoutOutsiders(workspaceId: string, type: string, value: unknown): Promise<unknown> {
  if (type !== "person" || !Array.isArray(value)) return value;
  const out = await outsiders(workspaceId, value);
  if (!out.size) return value;
  const kept = value.filter((id) => !out.has(String(id).toLowerCase()));
  return kept.length ? kept : null;
}

async function load(propId: string) {
  const [prop] = await db.select().from(schema.databaseProps).where(eq(schema.databaseProps.id, uuid.parse(propId)));
  if (!prop) throw new AppError("NOT_FOUND", "That column no longer exists.");
  return prop as typeof prop & Prop & { config: PropConfig };
}

async function liveDatabase(user: CurrentUser, id: string, need: "view" | "edit") {
  const page = await requirePage(user, id, need);
  if (page.kind !== "database") throw new AppError("VALIDATION", "That page isn't a table.");
  if (page.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
  return page;
}

/** 7.6 AC-25: a column hidden from this person can't be read, written or changed by them; it answers as if it were gone. */
export async function refuseHidden(user: CurrentUser, prop: { id: string; databasePageId: string }) {
  if ((await hiddenPropIds(user, prop.databasePageId)).has(prop.id)) throw new AppError("NOT_FOUND", "That column no longer exists.");
}

/** A property to change the schema of: needs Can edit on its table. */
export async function propForSchema(user: CurrentUser, propId: string) {
  const prop = await load(propId);
  await refuseHidden(user, prop);
  return { prop, database: await liveDatabase(user, prop.databasePageId, "edit") };
}

/** A property and row for writing one cell: needs Can edit on the row (which inherits the table's access). */
export async function propForCell(user: CurrentUser, rowId: string, propId: string) {
  const prop = await load(propId);
  await refuseHidden(user, prop);
  const row = await requirePage(user, uuid.parse(rowId), "edit");
  if (row.parentId !== prop.databasePageId) throw new AppError("VALIDATION", "That row isn't in this table.");
  const [database] = await db.select().from(schema.pages).where(eq(schema.pages.id, prop.databasePageId));
  if (!database || database.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
  return { prop, row, database };
}

/** A formula or rollup being saved can't read a column hidden from the person saving it (it would show them the value). */
export async function refuseHiddenReads(user: { workspaceId: string; role: OrgRole }, type: string, config: Record<string, unknown> | null | undefined) {
  const reads = readsOf(type, config);
  if (!reads.length) return;
  const hidden = await hiddenPropIds(user);
  if (reads.some((r) => hidden.has(r))) throw new AppError("NOT_FOUND", "That column no longer exists.");
}
