"use server";

/*
 * 4B Synced blocks: each synced block stores its Yjs document on a hidden page (kind = 'synced').
 * Multiple pages mount a nested Editor pointing at the same synced page id, so edits appear live
 * across every instance. "Synced" pages inherit access from the host page where they were created
 * (parentId = hostPageId) and are excluded from sidebars, search, page counts and subpage lists.
 */
import { and, desc, eq, ilike, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db";
import { AppError, myTeamspaceIds, pageAccess, pageLevels, requirePage } from "./pages";
import { touch } from "./page-data";
import { getCurrentUser } from "./session";

const { pages } = schema;
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();

/** Creates a hidden synced-block page inheriting access from `hostPageId`. */
export async function createSyncedBlock(hostPageId: string, label?: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const host = await requirePage(user, uuid.parse(hostPageId), "edit");
    if (host.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash first.");
    const title = z.string().trim().max(120).optional().parse(label) || "Synced block";
    const [row] = await db
      .insert(pages)
      .values({
        workspaceId: host.workspaceId,
        teamspaceId: host.teamspaceId,
        ownerId: host.teamspaceId ? null : user.id,
        parentId: host.id,
        kind: "synced",
        title,
        position: "a0",
        createdBy: user.id,
        ...touch(user),
      })
      .returning({ id: pages.id, title: pages.title });
    return { id: row.id, title: row.title, userName: user.name };
  });
}

/** Checks my access level on a synced block page before mounting its nested editor. */
export async function getSyncedInfo(syncedPageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await pageAccess(user, uuid.parse(syncedPageId));
    if (!a?.level || a.page.deletedAt || a.page.kind !== "synced") {
      throw new AppError("FORBIDDEN", "No access");
    }
    return { id: a.page.id, title: a.page.title, level: a.level, userName: user.name };
  });
}

/** Lists live synced blocks in the workspace that I can open, for linking an existing synced block. */
export async function listSyncedBlocks(query = "") {
  return run(async () => {
    const user = await getCurrentUser();
    const q = z.string().max(100).parse(query).trim();
    const tsIds = await myTeamspaceIds(user);
    void tsIds;
    const rows = await db
      .select({
        id: pages.id,
        parentId: pages.parentId,
        teamspaceId: pages.teamspaceId,
        ownerId: pages.ownerId,
        kind: pages.kind,
        accessRestricted: pages.accessRestricted,
        title: pages.title,
        lastEditedAt: pages.lastEditedAt,
      })
      .from(pages)
      .where(
        and(
          eq(pages.workspaceId, user.workspaceId),
          eq(pages.kind, "synced"),
          isNull(pages.deletedAt),
          q ? ilike(pages.title, `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) : undefined,
        ),
      )
      .orderBy(desc(pages.lastEditedAt))
      .limit(40);
    // Load ancestors needed for pageLevels
    const allLive = await db
      .select({
        id: pages.id,
        parentId: pages.parentId,
        teamspaceId: pages.teamspaceId,
        ownerId: pages.ownerId,
        kind: pages.kind,
        accessRestricted: pages.accessRestricted,
      })
      .from(pages)
      .where(and(eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt)));
    const levels = await pageLevels(user, allLive);
    return rows
      .filter((r) => levels.get(r.id))
      .slice(0, 20)
      .map((r) => ({ id: r.id, title: r.title || "Synced block" }));
  });
}
