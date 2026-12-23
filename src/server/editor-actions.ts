"use server";
/*
 * Data the page editor needs from the server: who I am, who can be @mentioned, which pages, and
 * the inbox's read/unread switches (WS-7).
 */
import { isClient } from "@/lib/access";
import { clientPeople } from "./client-shell";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db, schema } from "./db";
import { allSidebarPages, getPage, getSidebar, openPageIds } from "./pages";
import { getCurrentUser } from "./session";

/**
 * Me, active workspace people, and the live pages I can see, for the @ picker, comment authors and page-chip titles.
 * ponytail: the whole list in one call, after the page is up; search on the server past a few thousand pages.
 */
export async function getEditorDirectory() {
  const user = await getCurrentUser();
  // 7.6 AC-14: a client gets only the people they already meet (who shared with them, comment authors), never the staff list.
  if (isClient(user)) return { me: { id: user.id, name: user.name }, people: (await clientPeople(user)).map((p) => ({ ...p, email: "" })), pages: [] };
  const [{ people }, pages] = await Promise.all([getSidebar(user), allSidebarPages(user)]);
  return {
    me: { id: user.id, name: user.name },
    people: people.map((p) => ({ id: p.id, name: p.name, email: p.email })),
    pages: pages.map((p) => ({ id: p.id, title: p.title, iconEmoji: p.iconEmoji })),
  };
}
export type EditorDirectory = Awaited<ReturnType<typeof getEditorDirectory>>;

/**
 * What a page chip may say, for each id asked: the page's live title and icon when I can open it (rows and meetings
 * included), else that it is closed to me. The title written into the chip is never the answer.
 */
export async function getPageTitles(ids: string[]): Promise<Record<string, { title: string; iconEmoji: string | null } | { closed: true }>> {
  const v = z.array(z.uuid()).max(200).parse(ids);
  if (!v.length) return {};
  const open = await openPageIds(await getCurrentUser(), v);
  const rows = open.size ? await db.select({ id: schema.pages.id, title: schema.pages.title, iconEmoji: schema.pages.iconEmoji }).from(schema.pages).where(inArray(schema.pages.id, [...open])) : [];
  const by = new Map(rows.map((r) => [r.id, { title: r.title, iconEmoji: r.iconEmoji }]));
  return Object.fromEntries(v.map((id) => [id, by.get(id) ?? { closed: true as const }]));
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
