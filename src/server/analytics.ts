/*
 * 5B page analytics: views, viewers and editors of one page over 7, 30 or 90 days (page ⋯ ▸ Page analytics).
 * - Views: one page_views row per person, page and day, written when the page opens (getPageExtras). A view is
 *   one of those person-days, so reloading doesn't inflate the numbers; `count` keeps the raw opens.
 * - Editors: from page history (page_versions.editor_ids) plus the page's last edit, so anyone who can open the
 *   page sees them, as in the history panel.
 * - Who viewed (names): only people with Full access, which teamspace owners always have (src/lib/access.ts).
 * No "server-only" here (and ./pages, which has it, loads lazily) so analytics.test.ts can check the upsert.
 */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

const { pageViews, pageVersions, users } = schema;
export const ANALYTICS_DAYS = [7, 30, 90] as const;
export type AnalyticsDays = (typeof ANALYTICS_DAYS)[number];

/** The calendar day a view counts on. ponytail: UTC days; use the workspace's timezone once it has one. */
export const viewDay = (at: Date) => at.toISOString().slice(0, 10);

/** One view: today's row for this person and page, made or counted up. The same person, page and day never makes a second row. */
export const recordPageView = (userId: string, pageId: string, at = new Date()) =>
  db
    .insert(pageViews)
    .values({ pageId, userId, day: viewDay(at) })
    .onConflictDoUpdate({ target: [pageViews.pageId, pageViews.userId, pageViews.day], set: { count: sql`${pageViews.count} + 1` } });

export async function pageAnalytics(user: CurrentUser, pageId: string, days: AnalyticsDays) {
  const { AppError, pageAccess } = await import("./pages");
  const a = await pageAccess(user, pageId);
  if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
  const seeWho = a.level === "full" || a.role === "owner";
  const first = new Date(Date.now() - (days - 1) * 86_400_000);
  const since = viewDay(first);
  const [views, versions] = await Promise.all([
    db
      .select({ userId: pageViews.userId, day: pageViews.day, name: users.name })
      .from(pageViews)
      .innerJoin(users, eq(users.id, pageViews.userId))
      .where(and(eq(pageViews.pageId, pageId), gte(pageViews.day, since))),
    db.select({ editorIds: pageVersions.editorIds }).from(pageVersions).where(and(eq(pageVersions.pageId, pageId), gte(pageVersions.createdAt, new Date(`${since}T00:00:00Z`)))),
  ]);
  const editorIds = new Set(versions.flatMap((v) => v.editorIds));
  if (a.page.lastEditedBy && a.page.lastEditedAt && viewDay(a.page.lastEditedAt) >= since) editorIds.add(a.page.lastEditedBy);
  const editors = editorIds.size ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...editorIds])) : [];

  const perDay = new Map<string, number>();
  const viewers = new Map<string, { name: string; days: number; last: string }>();
  for (const v of views) {
    perDay.set(v.day, (perDay.get(v.day) ?? 0) + 1);
    const w = viewers.get(v.userId) ?? { name: v.name, days: 0, last: v.day };
    viewers.set(v.userId, { name: v.name, days: w.days + 1, last: v.day > w.last ? v.day : w.last });
  }
  const daily = Array.from({ length: days }, (_, i) => {
    const day = viewDay(new Date(first.getTime() + i * 86_400_000));
    return { day, views: perDay.get(day) ?? 0 };
  });
  return {
    days,
    views: views.length,
    viewers: viewers.size,
    daily,
    editors: editors.map((e) => e.name).sort((x, y) => x.localeCompare(y)),
    /** Null when the person may not see who viewed. */
    who: seeWho ? [...viewers].map(([id, v]) => ({ id, ...v })).sort((x, y) => y.last.localeCompare(x.last) || x.name.localeCompare(y.name)) : null,
  };
}
export type PageAnalytics = Awaited<ReturnType<typeof pageAnalytics>>;
