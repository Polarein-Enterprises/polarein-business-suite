import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Prop, Row } from "@/lib/db-props";
import { threadsOf } from "@/lib/threads";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

const { pages, databaseProps, dbTemplates, users } = schema;

export type Person = { id: string; name: string };

/** Active people in the workspace, for person cells. */
export function workspacePeople(user: CurrentUser): Promise<Person[]> {
  return db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true))).orderBy(asc(users.name));
}

/** A database's columns in order. Callers check access to the database page first. */
export async function getProps(databasePageId: string): Promise<Prop[]> {
  const rows = await db
    .select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, options: databaseProps.options })
    .from(databaseProps)
    .where(eq(databaseProps.databasePageId, databasePageId))
    .orderBy(sql`${databaseProps.position} collate "C"`);
  return rows;
}

/**
 * Everything the table view needs. `page` must come from requirePage, so access is already checked.
 * ponytail: loads every row at once; page through rows (keyset on position) past a few thousand.
 */
export async function getDatabase(user: CurrentUser, page: { id: string }) {
  const [props, rows, people] = await Promise.all([
    getProps(page.id),
    db
      .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, props: pages.props })
      .from(pages)
      .where(and(eq(pages.parentId, page.id), isNull(pages.deletedAt)))
      .orderBy(sql`${pages.position} collate "C"`),
    workspacePeople(user),
  ]);
  return { props, rows: rows.map((r): Row & { iconEmoji: string | null } => ({ ...r, props: r.props ?? {} })), people };
}

/**
 * Open comment threads per row, read from each row's stored doc (rows are pages with their own comments).
 * ponytail: decodes every row's Yjs state on each table view; keep a count column updated by collab past a few hundred rows.
 */
export async function rowCommentCounts(rowIds: string[]): Promise<Record<string, number>> {
  if (!rowIds.length) return {};
  const docs = await db.select({ id: schema.pageDocs.pageId, state: schema.pageDocs.state }).from(schema.pageDocs).where(inArray(schema.pageDocs.pageId, rowIds));
  return Object.fromEntries(docs.map((d) => [d.id, threadsOf(d.state).filter((t) => !t.resolved).length]).filter(([, n]) => n));
}

/** When the page is a row of a database: the database's columns and the people to pick from. */
export async function getRowContext(user: CurrentUser, page: { parentId: string | null; props: Record<string, unknown> | null }) {
  if (!page.parentId) return null;
  const [parent] = await db.select({ id: pages.id, kind: pages.kind, title: pages.title }).from(pages).where(eq(pages.id, page.parentId));
  if (parent?.kind !== "database") return null;
  const [props, people] = await Promise.all([getProps(parent.id), workspacePeople(user)]);
  return { database: { id: parent.id, title: parent.title }, props, values: page.props ?? {}, people };
}

/** Saved table templates in my workspace, newest first. */
export function listTemplates(user: CurrentUser) {
  return db
    .select({ id: dbTemplates.id, name: dbTemplates.name, description: dbTemplates.description, createdBy: dbTemplates.createdBy })
    .from(dbTemplates)
    .where(eq(dbTemplates.workspaceId, user.workspaceId))
    .orderBy(desc(dbTemplates.createdAt));
}
