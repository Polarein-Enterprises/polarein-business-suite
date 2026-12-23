"use server";
/*
 * 7.1 Make a copy (Google-style): name, destination, include subpages / comments, "share with the same people".
 * Needs to be able to open the page and, for Viewers and Commenters, the page's "can see the option to download, print,
 * and copy" setting on. The copier becomes the owner (My pages owner, or creator in a teamspace). The copy itself is
 * copyPageTree (src/server/duplicate.ts), shared with Duplicate.
 */
import { and, count, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast, isClient } from "@/lib/access";
import { canShareWithClients } from "@/lib/org-security";
import { db, schema } from "./db";
import { orgSecurity } from "./org-security";
import { copyPageTree } from "./duplicate";
import { followAsCreator } from "./notify/events";
import { AppError, NOT_ALLOWED_DOWNLOAD, pageAccess, requirePage, requireTeamspace } from "./pages";
import { getCurrentUser } from "./session";

const { pages, auditLog } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    const data = await fn();
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();

async function loadCopyable(pageId: string) {
  const user = await getCurrentUser();
  const a = await pageAccess(user, uuid.parse(pageId));
  if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
  if (isClient(user)) throw new AppError("FORBIDDEN", "Clients can't copy pages."); // 7.6 AC-11: a copy would carry the internal comments
  if (!a.canDownload) throw new AppError("FORBIDDEN", NOT_ALLOWED_DOWNLOAD);
  if (a.page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash to copy it.");
  if (a.page.kind === "meeting") throw new AppError("VALIDATION", "A meeting can't be copied.");
  return { user, a };
}

/** What the Make a copy dialog and the /copy screen show. `same` is the original's own place when this person may copy into it (the checks makeCopy makes), else null. */
export async function getCopyContext(pageId: string) {
  return run(async () => {
    const { user, a } = await loadCopyable(pageId);
    const [parent] = a.page.parentId ? await db.select({ kind: pages.kind, title: pages.title, deletedAt: pages.deletedAt, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId }).from(pages).where(eq(pages.id, a.page.parentId)) : [];
    const [kids] = await db.select({ n: count() }).from(pages).where(and(eq(pages.parentId, a.page.id), isNull(pages.deletedAt)));
    let same: { parentId: string | null; teamspaceId: string | null; label: string } | null = null;
    if (parent && parent.kind !== "database") {
      const pa = parent.deletedAt ? null : await pageAccess(user, a.page.parentId!);
      if (pa?.level && (parent.teamspaceId || parent.ownerId === user.id)) same = { parentId: a.page.parentId, teamspaceId: parent.teamspaceId, label: parent.title || "Untitled" };
    } else if (!parent && a.page.teamspaceId) {
      const [ts] = await db.select({ name: schema.teamspaces.name }).from(schema.teamspaces).where(eq(schema.teamspaces.id, a.page.teamspaceId));
      const ok = await requireTeamspace(user, a.page.teamspaceId).then(() => true, () => false);
      if (ts && ok) same = { parentId: null, teamspaceId: a.page.teamspaceId, label: ts.name };
    }
    return { title: a.page.title || "Untitled", kind: a.page.kind, isRow: parent?.kind === "database", hasSubpages: (kids?.n ?? 0) > 0, canShareSame: a.canShare, same };
  });
}
export type CopyContext = Extract<Awaited<ReturnType<typeof getCopyContext>>, { ok: true }>["data"];

const input = z.object({
  title: z.string().trim().min(1, "Give the copy a name.").max(200),
  destination: z.object({ parentId: uuid.nullable(), teamspaceId: uuid.nullable() }),
  includeSubpages: z.boolean(),
  includeComments: z.boolean(),
  shareWithSame: z.boolean(),
});

/** Makes the copy and returns its id. */
export async function makeCopy(pageId: string, raw: z.input<typeof input>) {
  return run(async () => {
    const { user, a } = await loadCopyable(pageId);
    const v = input.parse(raw);
    const root = a.page;
    const [parent] = root.parentId ? await db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, root.parentId)) : [];
    let dest: { teamspaceId: string | null; parentId: string | null };
    if (parent?.kind === "database") {
      // A row's copy is a new row in its table: that needs Can edit on the table, not just on the row.
      await requirePage(user, root.parentId!, "edit");
      dest = { teamspaceId: root.teamspaceId, parentId: root.parentId }; // a row stays in its table
    }
    else if (v.destination.parentId) {
      const into = await requirePage(user, v.destination.parentId);
      if (into.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
      if (into.kind === "database") throw new AppError("VALIDATION", "Pick a page or a teamspace, not a table.");
      if (!into.teamspaceId && into.ownerId !== user.id) throw new AppError("VALIDATION", "Pick a place in your own My pages or in a teamspace.");
      dest = { teamspaceId: into.teamspaceId, parentId: into.id };
    } else if (v.destination.teamspaceId) {
      await requireTeamspace(user, v.destination.teamspaceId);
      dest = { teamspaceId: v.destination.teamspaceId, parentId: null };
    } else dest = { teamspaceId: null, parentId: null };
    if (v.shareWithSame && !a.canShare) throw new AppError("FORBIDDEN", "Only people who can share this page can share the copy with the same people.");
    const sec = await orgSecurity(user.workspaceId);
    const grant = { full: atLeast(a.level, "full"), guestMax: canShareWithClients(sec, user.role) ? sec.clientMaxLevel : null };
    const id = await db.transaction(async (tx) => {
      const copy = await copyPageTree(tx, user.id, root, { title: v.title, dest, subpages: v.includeSubpages, comments: v.includeComments, sharing: v.shareWithSame, viewer: user, grant });
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: root.id, action: "page.copy", detail: { copy, ...v } });
      return copy;
    });
    await followAsCreator(user, id);
    return id;
  });
}
