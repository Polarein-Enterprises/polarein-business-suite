import "server-only";
/*
 * 7.1 Request access: what someone without access to a page sees at /p/<id> (not the page's contents). Whether the page
 * exists in their workspace, who owns it, and whether they've already asked.
 */
import { and, eq } from "drizzle-orm";
import { isClient } from "@/lib/access";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

const { pages, users, pageAccessRequests } = schema;

export async function accessGate(user: CurrentUser, pageId: string) {
  if (isClient(user)) return null; // 7.6 AC-6/14: a client is told nothing about pages not shared with them: it answers as a missing page
  const [page] = await db.select({ id: pages.id, ownerId: pages.ownerId, createdBy: pages.createdBy, pageOwnerId: pages.pageOwnerId, teamspaceId: pages.teamspaceId, deletedAt: pages.deletedAt, kind: pages.kind }).from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, user.workspaceId)));
  if (!page || page.deletedAt) return null;
  const ownerId = page.teamspaceId ? (page.pageOwnerId ?? page.createdBy) : page.ownerId;
  const [[owner], [pending]] = await Promise.all([
    ownerId ? db.select({ name: users.name }).from(users).where(eq(users.id, ownerId)) : [],
    db.select({ id: pageAccessRequests.id }).from(pageAccessRequests).where(and(eq(pageAccessRequests.pageId, pageId), eq(pageAccessRequests.userId, user.id), eq(pageAccessRequests.status, "pending"))),
  ]);
  return { ownerName: owner?.name ?? null, requested: Boolean(pending) };
}
