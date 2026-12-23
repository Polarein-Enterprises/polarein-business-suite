/*
 * Keeps saved filters honest across a retype: every condition on the column is marked, so a filter used as an access limit
 * (limit-problem.ts) stays broken until someone saves it again, even if the column is typed back. Views and client shares,
 * alert rules and workflow conditions. Same transaction as the retype.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { markRetyped } from "@/lib/views/exact";
import { alertRules, clientViewScopes, databaseViews, viewShares, workflows, workflowVersions } from "./db/schema";

import type { db } from "./db";

/** As table-engine.ts: callers pass their own transaction. */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

/** Marks the condition nodes of a workflow graph. */
const markGraph = (graph: unknown, propId: string) =>
  ((graph as { nodes?: { type?: string; config?: { filter?: unknown } }[] } | null)?.nodes ?? []).reduce((changed, n) => (n.type === "condition" && markRetyped(n.config?.filter, propId) ? true : changed), false);

export async function keepFilterType(tx: Tx, databaseId: string, propId: string, from: string, to: string) {
  if (from === to) return;
  const views = await tx.select({ id: databaseViews.id, spec: databaseViews.spec }).from(databaseViews).where(eq(databaseViews.databasePageId, databaseId)).for("update");
  for (const v of views) {
    const spec = v.spec as { filter?: unknown };
    if (markRetyped(spec?.filter, propId)) await tx.update(databaseViews).set({ spec }).where(eq(databaseViews.id, v.id));
  }
  if (views.length) {
    const scopes = await tx
      .select({ id: clientViewScopes.id, filter: clientViewScopes.extraFilter })
      .from(clientViewScopes)
      .innerJoin(viewShares, eq(viewShares.id, clientViewScopes.viewShareId))
      .where(inArray(viewShares.viewId, views.map((v) => v.id)));
    for (const s of scopes) if (markRetyped(s.filter, propId)) await tx.update(clientViewScopes).set({ extraFilter: s.filter }).where(eq(clientViewScopes.id, s.id));
  }
  const rules = await tx.select({ id: alertRules.id, filter: alertRules.filter }).from(alertRules).where(eq(alertRules.tableId, databaseId)).for("update");
  for (const r of rules) if (markRetyped(r.filter, propId)) await tx.update(alertRules).set({ filter: r.filter }).where(eq(alertRules.id, r.id));
  // A column id is unique, so any graph that mentions it is about this column.
  const names = `%${propId}%`;
  for (const w of await tx.select({ id: workflows.id, draft: workflows.draft }).from(workflows).where(sql`${workflows.draft}::text like ${names}`).for("update"))
    if (markGraph(w.draft, propId)) await tx.update(workflows).set({ draft: w.draft }).where(eq(workflows.id, w.id));
  for (const v of await tx.select({ id: workflowVersions.id, graph: workflowVersions.graph }).from(workflowVersions).where(sql`${workflowVersions.graph}::text like ${names}`).for("update"))
    if (markGraph(v.graph, propId)) await tx.update(workflowVersions).set({ graph: v.graph }).where(eq(workflowVersions.id, v.id));
}
