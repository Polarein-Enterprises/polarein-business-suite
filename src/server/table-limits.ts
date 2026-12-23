/*
 * 7.2 limits: 100 columns and 30 views a table. Only adding is refused; a table already over keeps working.
 * Call inside the transaction that adds, so two people can't both take the last place.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { AppError } from "./app-error";
import { db, schema } from "./db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export const MAX_COLUMNS = 100;
export const MAX_VIEWS = 30;

export async function requireColumnRoom(tx: Tx, tableId: string, adding = 1) {
  await tx.execute(sql`select 1 from pages where id = ${tableId} for no key update`);
  const n = await tx.$count(schema.databaseProps, eq(schema.databaseProps.databasePageId, tableId));
  if (n + adding > MAX_COLUMNS) throw new AppError("VALIDATION", `A table can have ${MAX_COLUMNS} columns. Delete one you no longer need first.`);
}

/** The table's own views (not the linked views placed on other pages). */
export async function requireViewRoom(tx: Tx, tableId: string) {
  await tx.execute(sql`select 1 from pages where id = ${tableId} for no key update`);
  const n = await tx.$count(schema.databaseViews, and(eq(schema.databaseViews.databasePageId, tableId), isNull(schema.databaseViews.hostPageId)));
  if (n >= MAX_VIEWS) throw new AppError("VALIDATION", `A table can have ${MAX_VIEWS} views. Delete one you no longer need first.`);
}
