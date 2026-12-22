/*
 * Keeps saved filters honest across a retype: conditions saved before types were stamped get the column's old type, so a
 * filter used as an access limit (limit-problem.ts) sees that the column changed. Same transaction as the retype.
 */
import { eq, inArray } from "drizzle-orm";
import { stampOldType } from "@/lib/views/exact";
import { clientViewScopes, databaseViews, viewShares } from "./db/schema";

import type { db } from "./db";

/** As table-engine.ts: callers pass their own transaction. */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

/** Every view of the table (shared with clients now or later) and every client share's own filter. */
export async function keepFilterType(tx: Tx, databaseId: string, propId: string, from: string, to: string) {
  if (from === to) return;
  const views = await tx.select({ id: databaseViews.id, spec: databaseViews.spec }).from(databaseViews).where(eq(databaseViews.databasePageId, databaseId)).for("update");
  if (!views.length) return;
  for (const v of views) {
    const spec = v.spec as { filter?: unknown };
    if (stampOldType(spec?.filter, propId, from)) await tx.update(databaseViews).set({ spec }).where(eq(databaseViews.id, v.id));
  }
  const scopes = await tx
    .select({ id: clientViewScopes.id, filter: clientViewScopes.extraFilter })
    .from(clientViewScopes)
    .innerJoin(viewShares, eq(viewShares.id, clientViewScopes.viewShareId))
    .where(inArray(viewShares.viewId, views.map((v) => v.id)));
  for (const s of scopes) if (stampOldType(s.filter, propId, from)) await tx.update(clientViewScopes).set({ extraFilter: s.filter }).where(eq(clientViewScopes.id, s.id));
}
