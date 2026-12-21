"use server";
/** Sidebar menu helpers, and the person's own sidebar (src/lib/sidebar-prefs.ts): Recent and Customize sidebar, in users.settings. */
import { and, eq, sql } from "drizzle-orm";
import { isUuid, pushRecent, readRecent, readSections, RECENT_KEY, SECTIONS_KEY, type SectionPrefs } from "@/lib/sidebar-prefs";
import { db, schema } from "./db";
import { AppError, requirePage } from "./pages";
import { getCurrentUser } from "./session";
import { recentItems, type RecentItem } from "./workspace";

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

/* The person's own sidebar: one jsonb statement each, so the other keys stay. */

const put = (key: string, value: unknown) => sql`coalesce(${schema.users.settings}, '{}'::jsonb) || jsonb_build_object(${key}::text, ${JSON.stringify(value)}::jsonb)`;

/** I opened this page or meeting: it goes to the top of my Recent. Returns the list as the sidebar shows it. */
export async function openedPage(id: string): Promise<RecentItem[]> {
  const user = await getCurrentUser();
  if (!isUuid(id)) return recentItems(user);
  const [page] = await db.select({ id: schema.pages.id }).from(schema.pages).where(and(eq(schema.pages.id, id), eq(schema.pages.workspaceId, user.workspaceId)));
  if (!page) return recentItems(user);
  // ponytail: read, then write the whole list; two tabs opening pages in the same instant can drop one of the two. Harmless for a Recent list.
  const next = pushRecent(readRecent(user.settings?.[RECENT_KEY]), id);
  await db.update(schema.users).set({ settings: put(RECENT_KEY, next) }).where(eq(schema.users.id, user.id));
  return recentItems(user, next);
}

/** Customize sidebar: which sections show, in what order. */
export async function saveSidebarSections(input: unknown): Promise<SectionPrefs> {
  const user = await getCurrentUser();
  const clean = readSections(input);
  await db.update(schema.users).set({ settings: put(SECTIONS_KEY, clean) }).where(eq(schema.users.id, user.id));
  return clean;
}
