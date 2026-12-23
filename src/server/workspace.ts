import { teamspaceProgress } from "@/server/teamspace-progress";
import "server-only";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, max, ne, notInArray, or, sql } from "drizzle-orm";
import { BUILTIN_PAGE_TEMPLATES } from "@/lib/page-templates";
import { db, schema } from "./db";
import { emailFor, myTeamspaceIds, pageLevels, sharedWithMe } from "./pages";
import { createTeamspaceError, listsTeamspace } from "./teamspace-access";
import { visibleNotices } from "./notify/visible";
import { unreadCount } from "./notify/stream";
import { notARow, notARowIn, notInlineTable } from "./page-filters";
import type { CurrentUser } from "./session";
import { readRecent, RECENT_KEY } from "@/lib/sidebar-prefs";

const { pages, teamspaces, teamspaceMembers, users, workspaces, favorites } = schema;

/** Same rule as visibleTo in pages.ts: the page is in one of my teamspaces or in my own My pages. */
export function visibleTo(user: CurrentUser, tsIds: string[]) {
  const mine = and(isNull(pages.teamspaceId), eq(pages.ownerId, user.id));
  return tsIds.length ? or(inArray(pages.teamspaceId, tsIds), mine)! : mine!;
}

/**
 * Keeps the rows whose page I can open: teamspace membership (visibleTo) is not enough, a restricted page (or one under a
 * restricted parent) is hidden from members who weren't given access. Loads the ancestors and asks pageLevels, as the sidebar does.
 */
export async function openable<T extends { id: string }>(user: CurrentUser, rows: T[]): Promise<T[]> {
  if (!rows.length) return rows;
  const ids = sql.join(rows.map((r) => sql`${r.id}::uuid`), sql`, `);
  const chain = await db.execute<{ id: string; parentId: string | null; teamspaceId: string | null; ownerId: string | null; kind: string; accessRestricted: boolean }>(sql`
    with recursive up as (
      select id, parent_id, teamspace_id, owner_id, kind, access_restricted, 0 as depth from pages where id in (${ids})
      union
      select p.id, p.parent_id, p.teamspace_id, p.owner_id, p.kind, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select distinct id, parent_id as "parentId", teamspace_id as "teamspaceId", owner_id as "ownerId", kind, access_restricted as "accessRestricted" from up`);
  const levels = await pageLevels(user, [...chain]);
  return rows.filter((r) => levels.get(r.id));
}

/** openable() for several lists at once: the chains they share are read and judged once. */
async function openableLists<T extends Record<string, { id: string }[]>>(user: CurrentUser, lists: T): Promise<T> {
  const all = new Map(Object.values(lists).flat().map((r) => [r.id, r]));
  const open = new Set((await openable(user, [...all.values()])).map((r) => r.id));
  return Object.fromEntries(Object.entries(lists).map(([k, rows]) => [k, rows.filter((r) => open.has(r.id))])) as T;
}

/** `realPage` for rows already known to be live and not table rows: asking that again per row triples the time. */
const listed = and(ne(pages.kind, "synced"), notInlineTable)!;

/** Everything the Workspace home (/) shows: counts, my teamspaces with their stats, recent pages, My pages, Favorites, people. */
export async function getWorkspaceHome(user: CurrentUser) {
  const tsIds = await myTeamspaceIds(user);
  const live = and(isNull(pages.deletedAt), visibleTo(user, tsIds));
  const [[ws], tsRows, memberCounts, pageAgg, people, recent, myPages, favs] = await Promise.all([
    db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, user.workspaceId)),
    tsIds.length
      ? db
          .select({
            id: teamspaces.id,
            name: teamspaces.name,
            iconEmoji: teamspaces.iconEmoji,
            iconUrl: teamspaces.iconUrl,
            description: teamspaces.description,
            status: teamspaces.status,
            progress: teamspaces.progress,
            showProgress: teamspaces.showProgress,
            reckonProject: teamspaces.reckonProject,
            progressTable: teamspaces.progressTable,
            position: teamspaceMembers.sidebarPosition,
          })
          .from(teamspaces)
          .innerJoin(teamspaceMembers, and(eq(teamspaceMembers.teamspaceId, teamspaces.id), eq(teamspaceMembers.userId, user.id)))
          .where(inArray(teamspaces.id, tsIds))
          .orderBy(sql`${teamspaceMembers.sidebarPosition} collate "C"`)
      : [],
    tsIds.length
      ? db.select({ id: teamspaceMembers.teamspaceId, n: count() }).from(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds)).groupBy(teamspaceMembers.teamspaceId)
      : [],
    // Real pages only: table rows (a 10k-row table would be 10k "pages") and Trash don't count. One pass for both
    // numbers: each teamspace's pages (without synced blocks and inline tables) and the total I see on the home.
    db
      .select({
        id: pages.teamspaceId,
        all: count(),
        n: sql<number>`(count(*) filter (where ${listed}))::int`,
        lastEditedAt: sql<string | null>`max(${pages.lastEditedAt}) filter (where ${listed})`.mapWith(pages.lastEditedAt),
      })
      .from(pages)
      .where(and(live, notARowIn(user.workspaceId)))
      .groupBy(pages.teamspaceId),
    db
      .select({ id: users.id, name: users.name, jobTitle: users.jobTitle, email: emailFor(user) })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true)))
      .orderBy(asc(users.name)),
    db
      .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, kind: pages.kind, lastEditedAt: pages.lastEditedAt, teamspaceId: pages.teamspaceId, teamspace: teamspaces.name, editorId: pages.lastEditedBy, editorName: users.name })
      .from(pages)
      .leftJoin(teamspaces, eq(teamspaces.id, pages.teamspaceId))
      .leftJoin(users, eq(users.id, pages.lastEditedBy))
      // The organisation is named for the index (pages_recent): the newest are then read, not sorted out of all.
      .where(and(eq(pages.workspaceId, user.workspaceId), live, notARow, isNotNull(pages.lastEditedAt)))
      .orderBy(desc(pages.lastEditedAt))
      // The Recently edited widgets filter (kind, teamspace) and cut (5 to 25) this list on the client.
      // ponytail: a narrow filter can come up short of its count; query per widget if that bites.
      .limit(100),
    db
      .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, lastEditedAt: pages.lastEditedAt })
      .from(pages)
      .where(and(isNull(pages.teamspaceId), eq(pages.ownerId, user.id), isNull(pages.parentId), isNull(pages.deletedAt)))
      .orderBy(sql`${pages.position} collate "C"`),
    db
      .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, lastEditedAt: pages.lastEditedAt })
      .from(favorites)
      .innerJoin(pages, eq(pages.id, favorites.pageId))
      .where(and(eq(favorites.userId, user.id), live))
      .orderBy(sql`${favorites.position} collate "C"`),
  ]);
  const members = new Map(memberCounts.map((r) => [r.id, r.n]));
  const agg = new Map(pageAgg.map((r) => [r.id, r]));
  return {
    workspaceName: ws?.name ?? "",
    counts: { teamspaces: tsRows.length, pages: pageAgg.reduce((n, r) => n + r.all, 0), people: people.length },
    teamspaces: await Promise.all(tsRows.map(async ({ reckonProject, progressTable, ...t }) => ({
      ...t,
      progress: await teamspaceProgress({ progress: t.progress, reckonProject, progressTable }),
      memberCount: members.get(t.id) ?? 0,
      pageCount: agg.get(t.id)?.n ?? 0,
      lastEditedAt: agg.get(t.id)?.lastEditedAt ?? null,
    }))),
    ...(await openableLists(user, { recent, myPages, favorites: favs })),
    /** Active people, for the Members list (drag people into a teamspace). */
    people,
  };
}
/**
 * Pages I opened lately, newest first (page_person_stats), limited to what I can see now.
 * ponytail: pages I only reach through a direct share are left out (same rule as the home's other page lists); widen with the sidebar's shared walk if asked.
 */
export async function recentlyVisited(user: CurrentUser, limit = 15) {
  const tsIds = await myTeamspaceIds(user);
  const s = schema.pagePersonStats;
  const rows = await db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, kind: pages.kind, teamspaceId: pages.teamspaceId, teamspace: teamspaces.name, visitedAt: s.lastViewedAt })
    .from(s)
    .innerJoin(pages, eq(pages.id, s.pageId))
    .leftJoin(teamspaces, eq(teamspaces.id, pages.teamspaceId))
    .where(and(eq(s.userId, user.id), isNotNull(s.lastViewedAt), isNull(pages.deletedAt), notARow, visibleTo(user, tsIds)))
    .orderBy(desc(s.lastViewedAt))
    .limit(limit * 3); // over-fetch: restricted pages are dropped below
  return (await openable(user, rows)).slice(0, limit);
}

/**
 * The sidebar's Recent (src/lib/sidebar-prefs.ts): what I opened, newest first, kept to what I can still open. Meetings
 * by the Meetings rule (filterVisibleMeetings), every other page (tables, dashboards, rows) by the page rules (openable).
 */
export async function recentItems(user: CurrentUser, ids = readRecent(user.settings?.[RECENT_KEY])) {
  if (!ids.length) return [];
  const rows = await db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, kind: pages.kind })
    .from(pages)
    .where(and(inArray(pages.id, ids), eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt), ne(pages.kind, "synced")));
  const meetingIds = rows.filter((r) => r.kind === "meeting").map((r) => r.id);
  const { filterVisibleMeetings } = await import("./meetings/core");
  const [okPages, okMeetings] = await Promise.all([openable(user, rows.filter((r) => r.kind !== "meeting")), meetingIds.length ? filterVisibleMeetings(user, meetingIds) : []]);
  const ok = new Set([...okPages.map((r) => r.id), ...okMeetings]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.filter((id) => ok.has(id)).map((id) => byId.get(id)!);
}
export type RecentItem = Awaited<ReturnType<typeof recentItems>>[number];

/** Meetings held today (workspace day) that I may see, earliest first. Same rule as the Meetings list (listMeetings). */
export async function meetingsToday(user: CurrentUser, now = new Date()) {
  const { workspaceMeta } = await import("./meetings/core");
  const { listMeetings } = await import("./meetings/service");
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: (await workspaceMeta(user.workspaceId)).timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const { items } = await listMeetings(user, { from: day, to: day, limit: 20 });
  return items.sort((a, b) => a.heldAt.localeCompare(b.heldAt));
}

export type WorkspaceHome = Awaited<ReturnType<typeof getWorkspaceHome>>;

/*
 * What the home's other widgets need (src/lib/home-layout.ts): teamspaces beyond mine (open ones I'm not in, and my
 * archived ones), who is in which of my teamspaces, the Inbox summary, page templates, and Shared with me (only when
 * a visible widget asks).
 */
export async function getHomeExtras(user: CurrentUser, need: { shared: boolean; meetings?: boolean }) {
  const tsIds = await myTeamspaceIds(user);
  const n = schema.notifications;
  const t = schema.pageTemplates;
  const member = sql<boolean>`exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaces.id} and m.user_id = ${user.id})`;
  const [extra, memberships, unread, latest, saved, shared, cantCreateTeamspace, visited, meetings] = await Promise.all([
    db
      .select({
        id: teamspaces.id,
        name: teamspaces.name,
        iconEmoji: teamspaces.iconEmoji,
        iconUrl: teamspaces.iconUrl,
        description: teamspaces.description,
        status: teamspaces.status,
        progress: teamspaces.progress,
        showProgress: teamspaces.showProgress,
        reckonProject: teamspaces.reckonProject,
        progressTable: teamspaces.progressTable,
        archived: sql<boolean>`${teamspaces.archivedAt} is not null`,
        isMember: member,
      })
      .from(teamspaces)
      // Guests: only teamspaces they're in (listsTeamspace), so no open ones they haven't joined.
      .where(and(eq(teamspaces.workspaceId, user.workspaceId), tsIds.length ? notInArray(teamspaces.id, tsIds) : undefined, listsTeamspace(user)))
      .orderBy(asc(teamspaces.name)),
    tsIds.length
      ? db.select({ teamspaceId: teamspaceMembers.teamspaceId, userId: teamspaceMembers.userId, role: teamspaceMembers.role, title: teamspaceMembers.title }).from(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds))
      : [],
    unreadCount(user),
    db
      .select({ id: n.id, kind: n.kind, createdAt: n.createdAt, readAt: n.readAt, pageId: sql<string>`coalesce(${n.pageId}::text, '')`, pageTitle: sql<string>`coalesce(${pages.title}, '')`, pageIcon: pages.iconEmoji, actorName: users.name, detail: n.detail, params: n.params, groupCount: n.groupCount })
      .from(n)
      .leftJoin(pages, eq(pages.id, n.pageId))
      .leftJoin(users, eq(users.id, n.actorId))
      .where(and(eq(n.userId, user.id), isNull(n.archivedAt), isNull(pages.deletedAt)))
      .orderBy(desc(n.createdAt))
      .limit(30)
      .then(async (rows) => (await visibleNotices(user, rows)).slice(0, 5)),
    db.select({ id: t.id, name: t.name, icon: sql<string | null>`${t.content} -> 0 ->> 'iconEmoji'` }).from(t).where(eq(t.workspaceId, user.workspaceId)).orderBy(asc(t.name)),
    need.shared ? sharedWithMe(user) : [],
    createTeamspaceError(user),
    recentlyVisited(user),
    need.meetings ? meetingsToday(user).catch(() => []) : null,
  ]);
  const ids = extra.map((x) => x.id);
  const [memberCounts, pageAgg] = ids.length
    ? await Promise.all([
        db.select({ id: teamspaceMembers.teamspaceId, n: count() }).from(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, ids)).groupBy(teamspaceMembers.teamspaceId),
        db.select({ id: pages.teamspaceId, n: count(), lastEditedAt: max(pages.lastEditedAt) }).from(pages).where(and(inArray(pages.teamspaceId, ids), isNull(pages.deletedAt), listed, notARowIn(user.workspaceId))).groupBy(pages.teamspaceId),
      ])
    : [[], []];
  const members = new Map(memberCounts.map((r) => [r.id, r.n]));
  const agg = new Map(pageAgg.map((r) => [r.id, r]));
  return {
    teamspaces: await Promise.all(
      extra.map(async ({ reckonProject, progressTable, ...x }) => ({
        ...x,
        progress: await teamspaceProgress({ progress: x.progress, reckonProject, progressTable }),
        memberCount: members.get(x.id) ?? 0,
        pageCount: agg.get(x.id)?.n ?? 0,
        lastEditedAt: agg.get(x.id)?.lastEditedAt ?? null,
      })),
    ),
    memberships,
    inbox: { unread, latest },
    templates: [...saved, ...BUILTIN_PAGE_TEMPLATES.map((b) => ({ id: b.key, name: b.name, icon: b.icon }))],
    shared: [...shared].sort((a, b) => a.title.localeCompare(b.title)),
    visited,
    /** null: not loaded (no visible Meetings widget when the page loaded). */
    meetings,
    /** Why "New teamspace" is off for me, or null. */
    cantCreateTeamspace,
  };
}
export type HomeExtras = Awaited<ReturnType<typeof getHomeExtras>>;
