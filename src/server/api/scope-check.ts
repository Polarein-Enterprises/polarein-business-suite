import { eq } from "drizzle-orm";
import { apiError, notFound, type ApiErrorBody } from "@/lib/api/errors";
import { authorizeScope, type Target, type TokenScope } from "@/lib/api/scopes";
import { db, schema } from "../db";

export type ScopedToken = { mode: "read" | "write"; scopes: TokenScope[] };
type Refusal = { status: number; body: ApiErrorBody };

/** null = the scope allows it (the owner's own access is checked afterwards by the existing action). The stored mode "write" is the phase 2d "read_write". */
export function checkScope(token: ScopedToken, operation: string, target: Target = {}): Refusal | null {
  const v = authorizeScope({ mode: token.mode === "write" ? "read_write" : "read", scopes: token.scopes }, operation, target);
  if (v === "ok") return null;
  return v === "forbidden" ? apiError("FORBIDDEN", "This token can't make changes.") : notFound();
}

/** A page's table (when it is a row) and teamspace, for checkScope. A table is its own table. Unknown page: empty target, so nothing is in scope. */
export async function targetOf(workspaceId: string, pageId: string): Promise<Target> {
  const [p] = await db.select({ id: schema.pages.id, kind: schema.pages.kind, parentId: schema.pages.parentId, teamspaceId: schema.pages.teamspaceId, ws: schema.pages.workspaceId }).from(schema.pages).where(eq(schema.pages.id, pageId)).limit(1);
  if (!p || p.ws !== workspaceId) return {};
  if (p.kind === "database") return { tableId: p.id, teamspaceId: p.teamspaceId };
  if (!p.parentId) return { teamspaceId: p.teamspaceId };
  const [par] = await db.select({ kind: schema.pages.kind, teamspaceId: schema.pages.teamspaceId }).from(schema.pages).where(eq(schema.pages.id, p.parentId)).limit(1);
  return par?.kind === "database" ? { tableId: p.parentId, teamspaceId: p.teamspaceId ?? par.teamspaceId } : { teamspaceId: p.teamspaceId };
}
