/* The staff's side of a client view's filter: which shared views show their clients nothing, and why. */
import "server-only";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Prop } from "@/lib/props/types";
import { computedColumns, filterColumns, type FilterProblem } from "@/lib/views/exact";
import { db } from "./db";
import { clientViewScopes, databaseViews, pages, viewShares } from "./db/schema";
import { getProps } from "./databases";
import { limitProblem } from "./limit-problem";
import { requirePage } from "./pages";
import type { CurrentUser } from "./session";
import { hiddenPropIds } from "./hidden-props";

/** Rows left out for clients because a worked-out column their filter reads failed or has no value. */
async function failedRows(databaseId: string, spec: unknown, extra: unknown, props: Prop[]): Promise<number> {
  const ids = computedColumns(props, filterColumns((spec as { filter?: unknown } | null)?.filter, extra));
  if (!ids.length) return 0;
  // The same test as workedOut (lib/views/exact.ts), in SQL.
  const bad = ids.map((id) => sql`not (computed ? ${id}::text) or computed ? ${`${id}:skipped`}::text or coalesce(computed->${id}::text ? 'error', false)`);
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(pages).where(and(eq(pages.parentId, databaseId), isNull(pages.deletedAt), or(...bad)));
  return r.n;
}

/** For the staff who can change the share (full access to the table): which of `viewIds` show their clients nothing or not every row, and why. */
export async function blockedClientViews(user: CurrentUser, databaseId: string, viewIds: string[]): Promise<Map<string, FilterProblem>> {
  const out = new Map<string, FilterProblem>();
  if (!viewIds.length) return out;
  const shared = await db
    .select({ viewId: databaseViews.id, spec: databaseViews.spec, extra: clientViewScopes.extraFilter })
    .from(viewShares)
    .innerJoin(clientViewScopes, eq(clientViewScopes.viewShareId, viewShares.id))
    .innerJoin(databaseViews, eq(databaseViews.id, viewShares.viewId))
    .where(and(inArray(viewShares.viewId, viewIds), eq(viewShares.workspaceId, user.workspaceId), or(isNull(viewShares.expiresAt), gt(viewShares.expiresAt, new Date()))));
  if (!shared.length) return out;
  const database = await requirePage(user, databaseId, "full").catch(() => null);
  if (!database) return out;
  const props = (await getProps(databaseId)) as Prop[];
  const hidden = await hiddenPropIds(user, databaseId); // AC-25: a problem never names a column this person can't see
  const unnamed = new Set(props.filter((p) => hidden.has(p.id)).map((p) => p.name));
  for (const s of shared) {
    const known = out.get(s.viewId);
    if (known && known.reason !== "rows_failed") continue;
    const problem = await limitProblem(database, s.spec, s.extra, props);
    const count = problem ? 0 : await failedRows(databaseId, s.spec, s.extra, props);
    if (problem) out.set(s.viewId, problem.column && unnamed.has(problem.column) ? { ...problem, column: "Hidden column" } : problem);
    else if (count > (known?.count ?? 0)) out.set(s.viewId, { reason: "rows_failed", count });
  }
  return out;
}
