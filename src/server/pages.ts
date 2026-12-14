import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { pageStats } from "@/lib/teamspace";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

const { pages, teamspaces, teamspaceMembers, teamspaceResources, users, favorites } = schema;

export class AppError extends Error {
  constructor(public code: "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "CONFLICT", message: string) {
    super(message);
  }
}

/** Teamspace ids the person belongs to (live teamspaces only). */
export async function myTeamspaceIds(user: CurrentUser): Promise<string[]> {
  const rows = await db
    .select({ id: teamspaces.id })
    .from(teamspaceMembers)
    .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
    .where(and(eq(teamspaceMembers.userId, user.id), isNull(teamspaces.archivedAt)));
  return rows.map((r) => r.id);
}

/** SQL condition: the page is in one of my teamspaces or in my own My pages. */
function visibleTo(user: CurrentUser, tsIds: string[]) {
  const mine = and(isNull(pages.teamspaceId), eq(pages.ownerId, user.id));
  return tsIds.length ? or(inArray(pages.teamspaceId, tsIds), mine)! : mine!;
}

/**
 * Loads a page the person may open, live or in Trash.
 * ponytail: access is "member of the teamspace, or owner of My pages". Page shares, guests and
 * clients (7.6) replace this check later; every service already calls it.
 */
export async function requirePage(user: CurrentUser, pageId: string) {
  const tsIds = await myTeamspaceIds(user);
  const [page] = await db.select().from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, user.workspaceId), visibleTo(user, tsIds)));
  if (!page) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
  return page;
}

export async function requireTeamspace(user: CurrentUser, teamspaceId: string) {
  if (!(await myTeamspaceIds(user)).includes(teamspaceId)) throw new AppError("FORBIDDEN", "You're not in this teamspace.");
}

/** SQL condition: the page isn't a database row (rows show inside their table, not in page trees). */
const notARow = sql`not exists (select 1 from pages db where db.id = ${pages.parentId} and db.kind = 'database')`;

export async function getSidebar(user: CurrentUser) {
  const tsIds = await myTeamspaceIds(user);
  const [tsRows, pageRows, favRows, people] = await Promise.all([
    tsIds.length
      ? db
          .select({ id: teamspaces.id, name: teamspaces.name, iconEmoji: teamspaces.iconEmoji, iconUrl: teamspaces.iconUrl, position: teamspaceMembers.sidebarPosition, showProgress: teamspaces.showProgress })
          .from(teamspaces)
          .innerJoin(teamspaceMembers, and(eq(teamspaceMembers.teamspaceId, teamspaces.id), eq(teamspaceMembers.userId, user.id)))
          .where(inArray(teamspaces.id, tsIds))
      : [],
    // ponytail: loads every live page I can see in one query; switch to per-level loading (getChildPages) past a few thousand pages.
    db
      .select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, title: pages.title, iconEmoji: pages.iconEmoji, position: pages.position, kind: pages.kind })
      .from(pages)
      .where(and(isNull(pages.deletedAt), visibleTo(user, tsIds), notARow)),
    db
      .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, position: favorites.position })
      .from(favorites)
      .innerJoin(pages, eq(pages.id, favorites.pageId))
      .where(and(eq(favorites.userId, user.id), isNull(pages.deletedAt), visibleTo(user, tsIds))),
    // The sidebar People group: drag them onto a teamspace from any page.
    db
      .select({ id: users.id, name: users.name, jobTitle: users.jobTitle, email: users.email })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true)))
      .orderBy(asc(users.name)),
  ]);
  return { teamspaces: tsRows, pages: pageRows, favorites: favRows, people };
}
export type Sidebar = Awaited<ReturnType<typeof getSidebar>>;

/** Everything the teamspace overview (/t/[id]) shows, plus the workspace people who could join. */
export async function getTeamspaceOverview(user: CurrentUser, teamspaceId: string) {
  await requireTeamspace(user, teamspaceId);
  const [[teamspace], members, pageRows, resources, people] = await Promise.all([
    db.select().from(teamspaces).where(eq(teamspaces.id, teamspaceId)),
    db
      .select({ userId: users.id, name: users.name, email: users.email, jobTitle: users.jobTitle, role: teamspaceMembers.role })
      .from(teamspaceMembers)
      .innerJoin(users, eq(users.id, teamspaceMembers.userId))
      .where(eq(teamspaceMembers.teamspaceId, teamspaceId))
      .orderBy(asc(users.name)),
    db
      .select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, title: pages.title, iconEmoji: pages.iconEmoji, position: pages.position, lastEditedAt: pages.lastEditedAt, kind: pages.kind })
      .from(pages)
      .where(and(eq(pages.teamspaceId, teamspaceId), isNull(pages.deletedAt), notARow)),
    db
      .select({ id: teamspaceResources.id, title: teamspaceResources.title, url: teamspaceResources.url })
      .from(teamspaceResources)
      .where(eq(teamspaceResources.teamspaceId, teamspaceId))
      .orderBy(sql`${teamspaceResources.position} collate "C"`),
    db
      .select({ id: users.id, name: users.name, email: users.email, jobTitle: users.jobTitle })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true)))
      .orderBy(asc(users.name)),
  ]);
  const memberIds = new Set(members.map((m) => m.userId));
  return {
    teamspace,
    members,
    pages: pageRows,
    stats: pageStats(pageRows),
    recent: pageRows
      .filter((p) => p.lastEditedAt)
      .sort((a, b) => b.lastEditedAt!.getTime() - a.lastEditedAt!.getTime())
      .slice(0, 5),
    resources,
    candidates: people.filter((p) => !memberIds.has(p.id)),
  };
}
export type TeamspaceOverview = Awaited<ReturnType<typeof getTeamspaceOverview>>;

/** Page plus its breadcrumb: home (teamspace or My pages), then every ancestor. */
export async function getPage(user: CurrentUser, pageId: string) {
  const page = await requirePage(user, pageId);
  const ancestors = await db.execute<{ id: string; title: string; icon_emoji: string | null; depth: number }>(sql`
    with recursive up as (
      select id, parent_id, title, icon_emoji, 0 as depth from pages where id = ${page.parentId}
      union all
      select p.id, p.parent_id, p.title, p.icon_emoji, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select id, title, icon_emoji, depth from up order by depth desc`);
  const [home] = page.teamspaceId
    ? await db.select({ name: teamspaces.name, iconEmoji: teamspaces.iconEmoji, iconUrl: teamspaces.iconUrl }).from(teamspaces).where(eq(teamspaces.id, page.teamspaceId))
    : [{ name: "My pages", iconEmoji: null, iconUrl: null }];
  const [fav] = await db.select({ p: favorites.pageId }).from(favorites).where(and(eq(favorites.userId, user.id), eq(favorites.pageId, pageId)));
  return {
    page,
    home,
    crumbs: [...ancestors].map((a) => ({ id: a.id, title: a.title, iconEmoji: a.icon_emoji })),
    isFavorite: Boolean(fav),
  };
}

/** Trash roots I can see, newest first. */
export async function listTrash(user: CurrentUser) {
  const tsIds = await myTeamspaceIds(user);
  return db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, deletedAt: pages.deletedAt, teamspace: teamspaces.name })
    .from(pages)
    .leftJoin(teamspaces, eq(teamspaces.id, pages.teamspaceId))
    .where(and(isNotNull(pages.deletedAt), sql`${pages.trashRootId} = ${pages.id}`, visibleTo(user, tsIds)))
    .orderBy(desc(pages.deletedAt));
}

/** Last sibling key in a home and parent, compared byte-wise like the client does. */
export async function lastSiblingPosition(home: { teamspaceId: string | null; ownerId: string | null }, parentId: string | null) {
  const [row] = await db
    .select({ position: pages.position })
    .from(pages)
    .where(
      and(
        home.teamspaceId ? eq(pages.teamspaceId, home.teamspaceId) : and(isNull(pages.teamspaceId), eq(pages.ownerId, home.ownerId!)),
        parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId),
        isNull(pages.deletedAt),
      ),
    )
    .orderBy(sql`${pages.position} collate "C" desc`)
    .limit(1);
  return row?.position ?? null;
}
