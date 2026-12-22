/* The staff's side of a client view's filter: which shared views show their clients nothing, and why. */
import "server-only";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { Prop } from "@/lib/props/types";
import type { FilterProblem } from "@/lib/views/exact";
import { db } from "./db";
import { clientViewScopes, databaseViews, viewShares } from "./db/schema";
import { getProps } from "./databases";
import { limitProblem } from "./limit-problem";
import { requirePage } from "./pages";
import type { CurrentUser } from "./session";

/** For the staff who can change the share (full access to the table): which of `viewIds` show their clients nothing, and why. */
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
  for (const s of shared) {
    if (out.has(s.viewId)) continue;
    const problem = await limitProblem(database, s.spec, s.extra, props);
    if (problem) out.set(s.viewId, problem);
  }
  return out;
}
