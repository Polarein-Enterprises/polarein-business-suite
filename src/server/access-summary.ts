/*
 * 7.6 AC-16 and AC-22 (and the 7.5 contracts): who can grant access to a page, who outside the firm can see it, and why a
 * person can open it. Every function checks the asker's own access first and scopes every query to their workspace.
 * Nothing here returns an email, and a page the asker can't open is never named. Server actions: access-summary-actions.ts.
 */
import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { LEVEL_LABEL, atLeast, isClient, type Level } from "@/lib/access";
import { canManageOrg } from "@/lib/org";
import { db, schema } from "./db";
import { AppError, chainOf, liveLinkLevel, myTeamspaceIds, pageAccess, requirePage, shareLive } from "./pages";
import type { CurrentUser } from "./session";

const { pageShares, viewShares, databaseViews, users, teams, teamMembers, teamspaces, teamspaceMembers, clientCompanies, pages } = schema;
const NOT_FOUND = "This page doesn't exist or you can't open it.";
const MAX_OWNERS = 5;

/** A person who is active, not removed, and a member of the workspace (not a client). */
const activeMember = (workspaceId: string) => and(eq(users.workspaceId, workspaceId), eq(users.active, true), isNull(users.removedAt), sql`${users.role} <> 'guest'`);

/**
 * Up to five active people who can grant access to the page (Full access today), in order: `first` (the person who linked a
 * file, say) when they qualify, then the page's owner, then people with a Full share on it or a parent, then teamspace owners.
 * Names only, no emails. The asker needs to be able to open the page.
 */
export async function listPageOwners(user: CurrentUser, pageId: string, opts: { first?: string | null } = {}): Promise<{ id: string; name: string }[]> {
  await requirePage(user, pageId, "view");
  const [chain, page] = await Promise.all([chainOf(pageId), db.select().from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, user.workspaceId))).then((r) => r[0])]);
  if (!page) throw new AppError("NOT_FOUND", NOT_FOUND);
  const [fullShares, tsOwners] = await Promise.all([
    db.select({ id: pageShares.userId }).from(pageShares).where(and(inArray(pageShares.pageId, chain.map((c) => c.id)), eq(pageShares.level, "full"), sql`${pageShares.userId} is not null`, shareLive())),
    page.teamspaceId ? db.select({ id: teamspaceMembers.userId }).from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, page.teamspaceId), eq(teamspaceMembers.role, "owner"))) : [],
  ]);
  const owner = page.teamspaceId ? (page.pageOwnerId ?? page.createdBy) : page.ownerId;
  const order = [...new Set([opts.first, owner, ...fullShares.map((s) => s.id), ...tsOwners.map((s) => s.id)].filter((x): x is string => !!x))].slice(0, 25);
  if (!order.length) return [];
  const people = await db.select().from(users).where(and(inArray(users.id, order), activeMember(user.workspaceId)));
  const byId = new Map(people.map((p) => [p.id, p]));
  const out: { id: string; name: string }[] = [];
  for (const id of order) {
    const p = byId.get(id);
    if (!p || out.length >= MAX_OWNERS) continue;
    if (id === owner || atLeast((await pageAccess(p, pageId))?.level, "full")) out.push({ id: p.id, name: p.name || "Someone" });
  }
  return out;
}

export type AudienceSummary = { clients: { company: string; count: number }[]; groups: number; publicLink: boolean };

/**
 * Who outside the firm can see this page: clients by company (from direct shares, clients teams, and shared views of this page or
 * its table), how many member groups it is shared with, and whether a public link is on. Null for a client. Counts and company
 * names only, never emails or people's names.
 */
export async function getPageAudienceSummary(user: CurrentUser, pageId: string): Promise<AudienceSummary | null> {
  if (isClient(user)) return null;
  await requirePage(user, pageId, "view");
  return audienceOf(user.workspaceId, pageId);
}

/** The counting itself. No access check: callers check first. */
async function audienceOf(workspaceId: string, pageId: string): Promise<AudienceSummary> {
  const [pageRows, viewRows, link] = await Promise.all([
    db.select({ userId: pageShares.userId, teamId: pageShares.teamId }).from(pageShares).innerJoin(pages, eq(pages.id, pageShares.pageId)).where(and(eq(pageShares.pageId, pageId), eq(pages.workspaceId, workspaceId), shareLive())),
    db
      .select({ userId: viewShares.userId, teamId: viewShares.teamId })
      .from(viewShares)
      .innerJoin(databaseViews, eq(databaseViews.id, viewShares.viewId))
      .where(and(eq(viewShares.workspaceId, workspaceId), or(eq(databaseViews.hostPageId, pageId), eq(databaseViews.databasePageId, pageId)), or(isNull(viewShares.expiresAt), sql`${viewShares.expiresAt} > now()`))),
    liveLinkLevel(pageId),
  ]);
  const rows = [...pageRows, ...viewRows];
  const teamIds = [...new Set(rows.map((r) => r.teamId).filter((x): x is string => !!x))];
  const teamRows = teamIds.length ? await db.select({ id: teams.id, kind: teams.kind }).from(teams).where(and(inArray(teams.id, teamIds), eq(teams.workspaceId, workspaceId))) : [];
  const clientTeams = teamRows.filter((t) => t.kind === "clients").map((t) => t.id);
  const viaTeam = clientTeams.length ? await db.select({ id: teamMembers.userId }).from(teamMembers).where(inArray(teamMembers.teamId, clientTeams)) : [];
  const ids = [...new Set([...rows.map((r) => r.userId).filter((x): x is string => !!x), ...viaTeam.map((m) => m.id)])];
  const clients = ids.length
    ? await db
        .select({ company: clientCompanies.name, n: sql<number>`count(distinct ${users.id})::int` })
        .from(users)
        .leftJoin(clientCompanies, and(eq(clientCompanies.id, users.clientCompanyId), eq(clientCompanies.workspaceId, workspaceId)))
        .where(and(inArray(users.id, ids), eq(users.workspaceId, workspaceId), eq(users.role, "guest"), eq(users.active, true), isNull(users.removedAt)))
        .groupBy(clientCompanies.name)
        .orderBy(clientCompanies.name)
    : [];
  return { clients: clients.map((c) => ({ company: c.company ?? "No company", count: c.n })), groups: teamRows.filter((t) => t.kind === "members").length, publicLink: !!link };
}

/**
 * 7.5 GW-13: before a file leaves the app for Drive. How many clients can see the page it is on (a row also counts its table's
 * shares and shared views) and whether a public link is on. A number only, no names.
 */
export async function getMoveAudience(user: CurrentUser, pageId: string): Promise<{ clients: number; publicLink: boolean }> {
  await requirePage(user, pageId, "view");
  const [page] = await db.select({ parentId: pages.parentId }).from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, user.workspaceId)));
  const [parent] = page?.parentId ? await db.select({ id: pages.id, kind: pages.kind }).from(pages).where(and(eq(pages.id, page.parentId), eq(pages.workspaceId, user.workspaceId))) : [];
  const all = await Promise.all([pageId, ...(parent?.kind === "database" ? [parent.id] : [])].map((id) => audienceOf(user.workspaceId, id)));
  // The larger of the two, not the sum: the same client is often on both.
  return { clients: Math.max(...all.map((a) => a.clients.reduce((n, c) => n + c.count, 0))), publicLink: all.some((a) => a.publicLink) };
}

/** Refuses a move to Drive from a page clients can see unless the person ticked the box. The count is the server's own. */
export async function requireClientsConfirmed(user: CurrentUser, pageId: string, confirmed?: boolean) {
  const { clients } = await getMoveAudience(user, pageId);
  if (clients && !confirmed) throw new AppError("VALIDATION", "Clients can see this page. Confirm that they won't be able to open this file, then move it.");
}

/**
 * Why this person can (or can't) open this page, in words. For people with Full access and for organisation owners and admins.
 * A parent page is named only if the asker can open it. Names only, no emails.
 */
export async function explainAccess(user: CurrentUser, pageId: string, targetUserId: string): Promise<string> {
  const mine = await pageAccess(user, pageId);
  if (!mine?.level || isClient(user)) throw new AppError("NOT_FOUND", NOT_FOUND);
  if (!atLeast(mine.level, "full") && !mine.isOwner && !canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only people with Full access can see why someone has access.");
  const [target] = await db.select().from(users).where(and(eq(users.id, targetUserId), eq(users.workspaceId, user.workspaceId)));
  if (!target) throw new AppError("NOT_FOUND", NOT_FOUND);
  const name = target.name || "This person";
  const a = await pageAccess(target, pageId);
  if (!a?.level) return `${name} can't open this page.`;
  const lv = LEVEL_LABEL[a.level as Level];
  if (a.isOwner || a.source === "owner") return `${name} owns this page and has ${lv}.`;
  if (a.source === "link") return `${name} opened the page's public link and has ${lv}.`;
  if (a.source === "teamspace") {
    const [ts] = a.page.teamspaceId ? await db.select({ name: teamspaces.name }).from(teamspaces).where(and(eq(teamspaces.id, a.page.teamspaceId), eq(teamspaces.workspaceId, user.workspaceId))) : [];
    return `${name} is in ${ts?.name ?? "the page's teamspace"}, so ${name} has ${lv}.`;
  }
  // A share: say what kind (the person, a teamspace, a group, everyone) and on which page.
  const at = a.fromPageId ?? pageId;
  const tsIds = await myTeamspaceIds(target);
  const myTeams = sql`${pageShares.teamId} in (select tm.team_id from team_members tm join teams t on t.id = tm.team_id where tm.user_id = ${target.id} and t.workspace_id = ${target.workspaceId})`;
  const shares = await db
    .select({ level: pageShares.level, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, teamId: pageShares.teamId, wide: pageShares.workspaceWide })
    .from(pageShares)
    .where(and(eq(pageShares.pageId, at), shareLive(), or(eq(pageShares.userId, target.id), tsIds.length ? inArray(pageShares.teamspaceId, tsIds) : undefined, myTeams, eq(pageShares.workspaceWide, true))));
  const best = shares.find((s) => s.level === a.level) ?? shares[0];
  const how = best?.userId ? `directly with ${name}` : best?.wide ? "with everyone in the workspace" : best?.teamId ? `with a group ${name} is in` : best?.teamspaceId ? `with a teamspace ${name} is in` : `with ${name}`;
  const where = at === pageId ? "this page" : (await pageAccess(user, at))?.level ? `the parent page "${(await db.select({ t: pages.title }).from(pages).where(and(eq(pages.id, at), eq(pages.workspaceId, user.workspaceId))))[0]?.t || "Untitled"}"` : "a parent page you can't open";
  return `${where === "this page" ? "This page is" : `${where[0].toUpperCase()}${where.slice(1)} is`} shared ${how}: ${name} has ${lv}.`;
}
