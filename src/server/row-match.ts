/*
 * Which rows a saved filter lets someone see: what a view shared with a client (client-views.ts) and the 7.9 alerts
 * (automations/recipients.ts) must decide the same way. Loaded by the collab process: no "server-only". Callers check access.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Prop } from "@/lib/props/types";
import { isGroup, MANY_OPS, NO_VALUE, opsFor, type Condition, type FilterGroup } from "@/lib/views/spec";
import { db, schema } from "./db";

const { clientCompanies, pages, rowLinks, users } = schema;

/**
 * Field types a client may be shown or filtered on. Left out on purpose: relation, rollup and formula (they can pull values from
 * other tables or rows outside the scope), person, created_by, edited_by, verification, signature, vote (they carry people),
 * files and subtable (other objects, served by URL), button, sla, status_history, unique_id, created_time, edited_time (derived
 * from row metadata). The scope editor greys these out.
 */
export const ALLOWED_TYPES = new Set<string>(["title", "text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "duration", "rating", "progress", "currency", "time", "place", "color", "icon", "barcode", "approval"]);

/** A filter is only safe to scope on when every condition is one the engine really applies: known allowed column, valid operator, a value. */
export function strictConditions(g: FilterGroup, props: Prop[]): boolean {
  const byId = new Map(props.map((p) => [p.id, p]));
  return g.children.every((c) => {
    if (isGroup(c)) return strictConditions(c, props);
    const p = byId.get((c as Condition).propId);
    if (!p || !ALLOWED_TYPES.has(p.type) || !opsFor(p).includes(c.op)) return false;
    if (MANY_OPS.includes(c.op)) return Array.isArray(c.value) && c.value.length > 0 && c.value.every((x) => typeof x === "string" && x !== ""); // the engine skips any other list
    return NO_VALUE.includes(c.op) || (c.value !== undefined && c.value !== null && c.value !== "");
  });
}

/** The company's row in the clients' table (7.6); null when the company has none. */
export async function companyRowId(workspaceId: string, companyId: string | null | undefined): Promise<string | null> {
  if (!companyId) return null;
  const [c] = await db.select({ rowId: clientCompanies.rowId }).from(clientCompanies).where(and(eq(clientCompanies.id, companyId), eq(clientCompanies.workspaceId, workspaceId)));
  return c?.rowId ?? null;
}

/** Row ids of this table linked, through a relation column to the company's own table, to the client's company row. */
export async function companyRowIds(workspaceId: string, companyId: string | null | undefined, props: Prop[]): Promise<Set<string>> {
  const rowId = await companyRowId(workspaceId, companyId);
  if (!rowId) return new Set();
  const [target] = await db.select({ parentId: pages.parentId }).from(pages).where(and(eq(pages.id, rowId), eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt)));
  if (!target?.parentId) return new Set();
  const rels = props.filter((p) => p.type === "relation" && p.config?.relation?.databaseId === target.parentId).map((p) => p.id);
  if (!rels.length) return new Set();
  const links = await db.select({ from: rowLinks.fromRowId }).from(rowLinks).where(and(inArray(rowLinks.propId, rels), eq(rowLinks.toRowId, rowId)));
  return new Set(links.map((l) => l.from));
}

/** The names a saved search matches on. Never sent to a reader as they are. */
export async function searchNames(workspaceId: string, rows: { props: Record<string, unknown> }[], props: Prop[]) {
  const rels = props.filter((p) => p.type === "relation").map((p) => p.id);
  const linked = [...new Set(rows.flatMap((r) => rels.flatMap((id) => (r.props[id] as string[] | undefined) ?? [])))];
  const [people, titles] = await Promise.all([
    db.select({ id: users.id, name: users.name }).from(users).where(eq(users.workspaceId, workspaceId)),
    linked.length ? db.select({ id: pages.id, title: pages.title }).from(pages).where(and(eq(pages.workspaceId, workspaceId), inArray(pages.id, linked))) : [],
  ]);
  return { people: new Map(people.map((u) => [u.id, u.name])), rowTitles: new Map(titles.map((t) => [t.id, t.title])) };
}

/** Relation cells as the linked row ids (all live ones: a filter reads them on the server, the reader never gets them). */
export async function readRelations(rows: { id: string; props: Record<string, unknown> }[], props: Prop[]) {
  const ids = props.filter((p) => p.type === "relation").map((p) => p.id);
  if (!ids.length || !rows.length) return;
  const links = await db
    .select({ propId: rowLinks.propId, from: rowLinks.fromRowId, to: rowLinks.toRowId })
    .from(rowLinks)
    .innerJoin(pages, eq(pages.id, rowLinks.toRowId))
    .where(and(inArray(rowLinks.propId, ids), inArray(rowLinks.fromRowId, rows.map((r) => r.id)), isNull(pages.deletedAt)));
  const cells = new Map<string, string[]>();
  for (const l of links) (cells.get(`${l.from}:${l.propId}`) ?? cells.set(`${l.from}:${l.propId}`, []).get(`${l.from}:${l.propId}`)!).push(l.to);
  for (const row of rows) for (const id of ids) row.props = { ...row.props, [id]: cells.get(`${row.id}:${id}`) ?? [] };
}
