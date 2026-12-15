"use server";
/* Settings ▸ Meetings ▸ Add destination: the tables (pages of kind 'database') the signed-in person can add rows to. */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "./db";
import { pageLevels } from "./pages";
import { getCurrentUser } from "./session";

const { pages } = schema;

export async function listEditableTables(): Promise<{ id: string; title: string; iconEmoji: string | null }[]> {
  const user = await getCurrentUser();
  if (user.role === "guest") return [];
  // pageLevels needs every ancestor, so load the workspace's live pages (as getSidebar does) and keep the tables.
  const rows = await db
    .select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, kind: pages.kind, accessRestricted: pages.accessRestricted, title: pages.title, iconEmoji: pages.iconEmoji })
    .from(pages)
    .where(and(eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt)));
  const levels = await pageLevels(user, rows);
  return rows
    .filter((r) => r.kind === "database" && ["edit", "full"].includes(levels.get(r.id) ?? ""))
    .map((r) => ({ id: r.id, title: r.title || "Untitled", iconEmoji: r.iconEmoji }))
    .sort((a, b) => a.title.localeCompare(b.title));
}
