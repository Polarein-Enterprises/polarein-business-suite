/* 7.9 AU-10, AU-11: what the two setup actions check. No "server-only" import (everything in this folder can load in collab). */
import { and, eq } from "drizzle-orm";
import type { Sql } from "postgres";
import { translator } from "../../i18n/translator";
import { accessNow } from "../access-sql";
import { AppError } from "../app-error";
import { db, schema } from "../db";
import { loadProps } from "../table-engine";
import { activeConnection } from "./connections";
import type { ConnectorKey } from "./registry";

const { databaseProps, pages } = schema;
const say = translator(undefined, "connectors");

/** A live table of this organisation the person has full access to, with a phone column and (WhatsApp) a checkbox column of it. */
export async function requireClientColumns(me: { id: string; workspaceId: string }, tableId: string, phonePropId: string, optInPropId?: string) {
  const access = await accessNow((db as unknown as { $client: Sql }).$client, me.id, tableId);
  const [table] = access.level === "full" && !access.trashed ? await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, tableId), eq(pages.workspaceId, me.workspaceId), eq(pages.kind, "database"))) : [];
  if (!table) throw new AppError("NOT_FOUND", say("error.noTable"));
  const props = await db.select({ id: databaseProps.id, type: databaseProps.type }).from(databaseProps).where(eq(databaseProps.databasePageId, tableId));
  const typeOf = new Map(props.map((p) => [p.id, p.type as string]));
  if (!["phone", "text"].includes(typeOf.get(phonePropId) ?? "") || (optInPropId && typeOf.get(optInPropId) !== "checkbox")) throw new AppError("VALIDATION", say("error.badColumn"));
}

export async function requireFree(workspaceId: string, key: ConnectorKey) {
  if (await activeConnection(workspaceId, key)) throw new AppError("CONFLICT", say("error.alreadyConnected"));
}

/**
 * 7.9 AU-7, AU-8: a live table of this organisation the person has full access to, and its columns. `wanted` is column id to
 * the types it may have; a column that is missing or of another type is refused.
 */
export async function requireColumns(me: { id: string; workspaceId: string }, tableId: string, wanted: [string, string[]][]) {
  const access = await accessNow((db as unknown as { $client: Sql }).$client, me.id, tableId);
  const [table] = access.level === "full" && !access.trashed ? await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, tableId), eq(pages.workspaceId, me.workspaceId), eq(pages.kind, "database"))) : [];
  if (!table) throw new AppError("NOT_FOUND", say("error.noTable"));
  const props = await loadProps(db, tableId);
  const byId = new Map(props.map((p) => [p.id, p]));
  if (wanted.some(([id, types]) => !types.includes(byId.get(id)?.type ?? ""))) throw new AppError("VALIDATION", say("error.badColumn"));
  return byId;
}
