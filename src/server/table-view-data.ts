/*
 * Everything a table page shows that changes with its rows and columns. The page renders it, and an open table asks
 * for it again (GET /api/databases/<id>/view) after a cell edit or a ping, so the app around it isn't rendered again.
 * Callers check access first.
 */
import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { getVisibleProps, rowCommentCounts, workspacePeople } from "./databases";
import { openPageIds } from "./pages";
import { listViews, runView } from "./views";
import { tableUpdating } from "./table-work";
import { newFromMeetingsToday, rowOrigin, rowOrigins } from "./meetings/tasks";
import { readRecent, RECENT_KEY } from "@/lib/sidebar-prefs";
import type { Prop } from "@/lib/props/types";
import type { CurrentUser } from "./session";

/** The page's query string: ?v= picks the tab, ?q= searches, ?more=<n>:<group> is "Load more", ?from/?to a calendar's days. */
export async function tableViewData(user: CurrentUser, tableId: string, sp: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const [props, people] = await Promise.all([getVisibleProps(user, tableId) as Promise<Prop[]>, workspacePeople(user)]);
  const views = await listViews(user, tableId, props);
  const active = views.find((v) => v.id === one(sp.v)) ?? views[0];
  const search = one(sp.q).slice(0, 200);
  const shown = Object.fromEntries(
    [sp.more ?? []].flat().flatMap((m) => {
      const i = m.indexOf(":");
      const n = Number(m.slice(0, i));
      return i > 0 && Number.isInteger(n) && n > 0 ? [[m.slice(i + 1), Math.min(n, 10_000)]] : [];
    }),
  );
  const day = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "");
  const window = day(one(sp.from)) && day(one(sp.to)) ? { start: one(sp.from), end: one(sp.to) } : undefined; // calendar days (M4)
  const data = await runView(user, tableId, active.spec, { search, shown, window, screen: true }, { props, people });
  const rowIds = data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((s) => s.rows)]).map((r) => r.id);
  return {
    props,
    people,
    views,
    activeId: active.id,
    data,
    search,
    updating: await tableUpdating(tableId),
    commentCounts: await rowCommentCounts(rowIds),
    meetingOrigins: await rowOrigins(rowIds),
    meetingStrip: await meetingStrip(user, tableId),
    sidebarRows: await sidebarRows(user, tableId),
  };
}
export type TableViewData = Awaited<ReturnType<typeof tableViewData>>;

/** A meeting is named only to someone who may open it. */
async function meetingStrip(user: CurrentUser, tableId: string) {
  const rows = await newFromMeetingsToday(user.workspaceId, tableId);
  const open = await openPageIds(user, rows.map((r) => r.meetingId).filter((x): x is string => Boolean(x)));
  return rows.map((r) => ({ ...r, meetingTitle: open.has(r.meetingId!) ? r.meetingTitle : null }));
}

/** The "From meeting" badge of a row, only for someone who may open that meeting. */
export async function rowOriginFor(user: CurrentUser, rowId: string) {
  const found = await rowOrigin(rowId);
  return found?.meetingId && (await openPageIds(user, [found.meetingId])).has(found.meetingId) ? found : null;
}

/** The rows of this table my sidebar names (Favorites, Recent). The screen renders the sidebar again only when this changes. */
async function sidebarRows(user: CurrentUser, tableId: string) {
  const { pages, favorites } = schema;
  const recent = readRecent(user.settings?.[RECENT_KEY]);
  const mine = sql`exists (select 1 from ${favorites} where ${favorites.pageId} = ${pages.id} and ${favorites.userId} = ${user.id})`;
  const rows = await db
    .select({ id: pages.id, title: pages.title, icon: pages.iconEmoji })
    .from(pages)
    .where(and(eq(pages.parentId, tableId), isNull(pages.deletedAt), or(mine, recent.length ? inArray(pages.id, recent) : undefined)))
    .orderBy(pages.id);
  return JSON.stringify(rows);
}
