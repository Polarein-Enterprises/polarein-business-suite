import { teamspaceProgress } from "@/server/reckon";
import "server-only";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, max, or, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { myTeamspaceIds } from "./pages";
import type { CurrentUser } from "./session";

const { pages, teamspaces, teamspaceMembers, users, workspaces, favorites } = schema;

/** Same rule as visibleTo in pages.ts: the page is in one of my teamspaces or in my own My pages. */
function visibleTo(user: CurrentUser, tsIds: string[]) {
  const mine = and(isNull(pages.teamspaceId), eq(pages.ownerId, user.id));
  return tsIds.length ? or(inArray(pages.teamspaceId, tsIds), mine)! : mine!;
}

/** Everything the Workspace home (/) shows: counts, my teamspaces with their stats, recent pages, My pages, Favorites, people. */
export async function getWorkspaceHome(user: CurrentUser) {
  const tsIds = await myTeamspaceIds(user);
  const live = and(isNull(pages.deletedAt), visibleTo(user, tsIds));
  const [[ws], tsRows, memberCounts, pageAgg, [pageTotal], people, recent, myPages, favs] = await Promise.all([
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
    tsIds.length
      ? db
          .select({ id: pages.teamspaceId, n: count(), lastEditedAt: max(pages.lastEditedAt) })
          .from(pages)
          .where(and(inArray(pages.teamspaceId, tsIds), isNull(pages.deletedAt)))
          .groupBy(pages.teamspaceId)
      : [],
    db.select({ n: count() }).from(pages).where(live),
    db
      .select({ id: users.id, name: users.name, jobTitle: users.jobTitle, email: users.email })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true)))
      .orderBy(asc(users.name)),
    db
      .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, lastEditedAt: pages.lastEditedAt, teamspace: teamspaces.name })
      .from(pages)
      .leftJoin(teamspaces, eq(teamspaces.id, pages.teamspaceId))
      .where(and(live, isNotNull(pages.lastEditedAt)))
      .orderBy(desc(pages.lastEditedAt))
      .limit(8),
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
    counts: { teamspaces: tsRows.length, pages: pageTotal.n, people: people.length },
    teamspaces: await Promise.all(tsRows.map(async ({ reckonProject, ...t }) => ({
      ...t,
      progress: await teamspaceProgress({ progress: t.progress, reckonProject }),
      memberCount: members.get(t.id) ?? 0,
      pageCount: agg.get(t.id)?.n ?? 0,
      lastEditedAt: agg.get(t.id)?.lastEditedAt ?? null,
    }))),
    recent,
    myPages,
    favorites: favs,
    /** Active people, for the Members list (drag people into a teamspace). */
    people,
  };
}
export type WorkspaceHome = Awaited<ReturnType<typeof getWorkspaceHome>>;
