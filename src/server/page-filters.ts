/*
 * Which pages count as pages. Table rows are pages whose parent is a table (pages.kind 'database'); they show inside
 * their table, never in page counts, page lists or Recently edited. No "server-only", so the test can render it.
 */
import { and, isNull, ne, sql } from "drizzle-orm";
import { pages } from "./db/schema";

/** SQL condition: the page isn't a table row. */
export const notARow = sql`not exists (select 1 from pages db where db.id = ${pages.parentId} and db.kind = 'database')`;

/** SQL condition: the page isn't an inline database inside another page (inline tables stay hidden from sidebar/counts). */
export const notInlineTable = sql`not (${pages.kind} = 'database' and coalesce(${pages.props}->>'inline', '') = 'true')`;

/** SQL condition: a real page (or table) a person would count: not in Trash, not a table row, not a synced-block container, and not an inline table. */
export const realPage = and(isNull(pages.deletedAt), notARow, ne(pages.kind, "synced"), notInlineTable)!;
