/*
 * 7.7: "this id is a live row of a live table" in one place, for the REST routes and the MCP tools. The person's own access is
 * checked first (requirePage), then the kind, so a wrong kind reads as not found.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { AppError, requirePage } from "../pages";
import type { CurrentUser } from "../session";

export async function liveRowOf(actor: CurrentUser, id: string, need: "view" | "edit" = "view") {
  const p = await requirePage(actor, id, need);
  if (p.deletedAt || !p.parentId) throw new AppError("NOT_FOUND", "Not found.");
  const [parent] = await db.select({ kind: schema.pages.kind, deletedAt: schema.pages.deletedAt }).from(schema.pages).where(eq(schema.pages.id, p.parentId));
  if (parent?.kind !== "database" || parent.deletedAt) throw new AppError("NOT_FOUND", "Not found.");
  return p;
}
