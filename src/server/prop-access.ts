/*
 * Who may change what on a table: the schema (rename, icon, retype, delete a property) is editing the database page;
 * a cell is editing its row (a row follows the table's access unless it has its own). Kept apart from the "use server"
 * actions so the rules can be tested with a given user.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Prop } from "@/lib/db-props";
import type { PropConfig } from "@/lib/props/types";
import { db, schema } from "./db";
import { AppError, requirePage } from "./pages";
import type { CurrentUser } from "./session";

const uuid = z.uuid();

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

/** A property to change the schema of: needs Can edit on its table. */
export async function propForSchema(user: CurrentUser, propId: string) {
  const prop = await load(propId);
  return { prop, database: await liveDatabase(user, prop.databasePageId, "edit") };
}

/** A property and row for writing one cell: needs Can edit on the row (which inherits the table's access). */
export async function propForCell(user: CurrentUser, rowId: string, propId: string) {
  const prop = await load(propId);
  const row = await requirePage(user, uuid.parse(rowId), "edit");
  if (row.parentId !== prop.databasePageId) throw new AppError("VALIDATION", "That row isn't in this table.");
  const [database] = await db.select().from(schema.pages).where(eq(schema.pages.id, prop.databasePageId));
  if (!database || database.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
  return { prop, row, database };
}
