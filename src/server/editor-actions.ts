"use server";
/*
 * Data the page editor needs from the server: who I am, who can be @mentioned, which pages, and
 * the inbox's read/unread switches (WS-7).
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db, schema } from "./db";
import { isClient } from "@/lib/access";
import { getPage, getSidebar, pageLevels } from "./pages";
import { getCurrentUser } from "./session";

/**
 * Me, active workspace people, and the live pages I can see, for the @ picker, comment authors and page-chip titles.
 * ponytail: the whole list in one call (the sidebar already loads the same pages); search on the server past a few thousand pages.
 */
export async function getEditorDirectory() {
  const user = await getCurrentUser();
  const { people, pages } = await getSidebar(user);
  return {
    me: { id: user.id, name: user.name },
    people: people.map((p) => ({ id: p.id, name: p.name, email: p.email })),
    pages: pages.map((p) => ({ id: p.id, title: p.title, iconEmoji: p.iconEmoji })),
  };
}
export type EditorDirectory = Awaited<ReturnType<typeof getEditorDirectory>>;

/** Live titles for page chips, for pages I can see. Unknown or hidden ids are left out. */
export async function getPageTitles(ids: string[]) {
  const v = z.array(z.uuid()).max(200).parse(ids);
  if (!v.length) return {};
  const { pages } = await getSidebar(await getCurrentUser());
  const want = new Set(v);
  return Object.fromEntries(pages.filter((p) => want.has(p.id)).map((p) => [p.id, { title: p.title, iconEmoji: p.iconEmoji }]));
}

/** My Inbox, newest first, archived ones included (the Archived tab); notifications on deleted pages drop out. */
export async function listNotifications() {
  const user = await getCurrentUser();
  const n = schema.notifications;
  const rows = await db
    .select({ id: n.id, kind: n.kind, createdAt: n.createdAt, readAt: n.readAt, archivedAt: n.archivedAt, pageId: sql<string>`coalesce(${n.pageId}::text, '')`, pageTitle: sql<string>`coalesce(${schema.pages.title}, '')`, pageIcon: schema.pages.iconEmoji, actorId: n.actorId, actorName: schema.users.name, detail: n.detail })
    .from(n)
    .leftJoin(schema.pages, eq(schema.pages.id, n.pageId))
    .leftJoin(schema.users, eq(schema.users.id, n.actorId))
    .where(and(eq(n.userId, user.id), isNull(schema.pages.deletedAt)))
    .orderBy(desc(n.createdAt))
    .limit(200);
  if (!isClient(user)) return rows;
  // 7.6: a client keeps only the items whose page they can still open (a share may have ended since). One batched check.
  const ids = [...new Set(rows.map((r) => r.pageId).filter(Boolean))]; // a notice with no page (a teamspace request) never reaches a client
  const pg = ids.length ? await db.select({ id: schema.pages.id, parentId: schema.pages.parentId, teamspaceId: schema.pages.teamspaceId, ownerId: schema.pages.ownerId, kind: schema.pages.kind, accessRestricted: schema.pages.accessRestricted }).from(schema.pages).where(inArray(schema.pages.id, ids)) : [];
  const levels = await pageLevels(user, pg);
  return rows.filter((r) => r.pageId && levels.get(r.pageId));
}

const ids = z.array(z.uuid()).max(500);

/** Marks my notifications read or unread; no ids means all of them. */
export async function setNotificationsRead(list: string[] | null, read: boolean) {
  const user = await getCurrentUser();
  const n = schema.notifications;
  const v = list === null ? null : ids.parse(list);
  await db
    .update(n)
    .set({ readAt: read ? new Date() : null })
    .where(and(eq(n.userId, user.id), v ? inArray(n.id, v) : undefined, read ? isNull(n.readAt) : undefined));
  revalidatePath("/inbox");
}

/** Archives my notifications (and marks them read), or moves them back to the Inbox. Only ever my own rows. */
export async function setNotificationsArchived(list: string[], archived: boolean) {
  const user = await getCurrentUser();
  const n = schema.notifications;
  const v = ids.min(1).parse(list);
  await db
    .update(n)
    .set(archived ? { archivedAt: sql`now()`, readAt: sql`coalesce(${n.readAt}, now())` } : { archivedAt: null })
    .where(and(eq(n.userId, user.id), inArray(n.id, v)));
  revalidatePath("/inbox");
}

/** The breadcrumb block (4A): the page's home, its ancestors and its title, as the page header shows them. */
export async function getPageCrumbs(pageId: string) {
  const { page, home, crumbs } = await getPage(await getCurrentUser(), z.uuid().parse(pageId));
  return { home: { name: home.name, iconEmoji: home.iconEmoji, iconUrl: home.iconUrl, href: page.teamspaceId ? `/t/${page.teamspaceId}` : "/" }, crumbs, title: page.title };
}
