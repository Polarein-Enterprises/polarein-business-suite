import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db, schema } from "../db";

const { apiTokens, apiTokenScopes, pages, pageOrigins, mcpGrants, users } = schema;

/** 7.2's field-change warning: live tokens that reach this table, directly or through its teamspace. */
export async function listApiConsumersForTable(workspaceId: string, tableId: string): Promise<{ id: string; name: string; mode: "read" | "write"; status: "active" | "paused"; lastUsedAt: Date | null }[]> {
  const [tbl] = await db.select({ teamspaceId: pages.teamspaceId }).from(pages).where(and(eq(pages.id, tableId), eq(pages.workspaceId, workspaceId))).limit(1);
  if (!tbl) return [];
  const reach = tbl.teamspaceId ? or(eq(apiTokenScopes.tableId, tableId), eq(apiTokenScopes.teamspaceId, tbl.teamspaceId)) : eq(apiTokenScopes.tableId, tableId);
  const rows = await db
    .selectDistinct({ id: apiTokens.id, name: apiTokens.name, mode: apiTokens.mode, status: apiTokens.status, lastUsedAt: apiTokens.lastUsedAt })
    .from(apiTokens)
    .innerJoin(apiTokenScopes, eq(apiTokenScopes.tokenId, apiTokens.id))
    .where(and(eq(apiTokens.workspaceId, workspaceId), ne(apiTokens.status, "revoked"), reach));
  return rows.map((r) => ({ ...r, status: r.status as "active" | "paused" })).sort((a, b) => a.name.localeCompare(b.name));
}

/** 7.7 card logic 11: connector grants that may write, counted for the same warning. */
export async function countMcpWriters(workspaceId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(mcpGrants).where(and(eq(mcpGrants.workspaceId, workspaceId), eq(mcpGrants.status, "active"), sql`'write' = any(${mcpGrants.scopes})`));
  return r.n;
}

/** "API token: <name>" for pages a token made (page_origins source 'api'), and "Created by Claude (for <person>)" for the connector (source 'mcp'), keyed by page id. Other pages are absent. */
export async function getApiAttribution(pageIds: string[]): Promise<Map<string, string>> {
  if (!pageIds.length) return new Map();
  // One array parameter: a whole table's ids as separate parameters take longer to send than the query takes.
  const these = sql`${pageOrigins.pageId} = any(${`{${pageIds.join(",")}}`}::uuid[])`;
  const rows = await db
    .select({ id: pageOrigins.pageId, name: apiTokens.name })
    .from(pageOrigins)
    .innerJoin(apiTokens, eq(apiTokens.id, pageOrigins.sourceId))
    .where(and(sql`${pageOrigins.source} = 'api'`, these));
  const out = new Map(rows.map((r) => [r.id, `API token: ${r.name}`]));
  // Pages Claude made through the connector (source 'mcp', source_id = the grant): "Created by Claude (for <person>)".
  const viaMcp = await db
    .select({ id: pageOrigins.pageId, name: users.name })
    .from(pageOrigins)
    .innerJoin(mcpGrants, eq(mcpGrants.id, pageOrigins.sourceId))
    .innerJoin(users, eq(users.id, mcpGrants.userId))
    .where(and(sql`${pageOrigins.source} = 'mcp'`, these));
  for (const r of viaMcp) out.set(r.id, `Created by Claude (for ${r.name})`);
  return out;
}
