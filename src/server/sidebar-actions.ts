"use server";
/** Sidebar menu helpers. */
import { eq } from "drizzle-orm";
import { db, schema } from "./db";
import { AppError, requirePage } from "./pages";
import { getCurrentUser } from "./session";

/** "Last edited by X · time" for a page's sidebar menu, loaded when the menu opens. */
export async function pageLastEdited(pageId: string): Promise<{ name: string | null; at: string } | null> {
  const user = await getCurrentUser();
  try {
    const p = await requirePage(user, pageId, "view");
    if (!p.lastEditedAt) return null;
    const [u] = p.lastEditedBy ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, p.lastEditedBy)) : [];
    return { name: u?.name ?? null, at: p.lastEditedAt.toISOString() };
  } catch (e) {
    if (e instanceof AppError) return null;
    throw e;
  }
}
