import { AppError } from "./app-error";
import { generateKeyBetween } from "fractional-indexing";
import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { cache } from "react";
import { pageStats } from "@/lib/teamspace";
import { atLeast, canDownload, canShare, clientLevel, effectiveAccess, isClient, maxLevel, roleLevel, type ChainNode, type Level, type LinkLevel } from "@/lib/access";
import { canEdit, type TeamspaceRole } from "@/lib/teamspace-roles";
import { canManageTeamspace } from "@/lib/access";
import { canManageOrg } from "@/lib/org";
import { db, schema } from "./db";
import { hasCapability } from "./capabilities";
import { emailFor } from "./email-for";
import { notARowIn } from "./page-filters";
import { createTeamspaceError, manageTeamspaceError, teamsForTeamspace } from "./teamspace-access";
import type { CurrentUser } from "./session";

const { pages, teamspaces, teamspaceMembers, teamspaceResources, users, favorites } = schema;

export { AppError };

/** Database lock (pageOptions.dbLocked): columns, options and shared views can't change; rows still can. */
/** What is in Trash is read-only until it is restored (R36 S-4). */
export function requireNotTrashed(page: { deletedAt?: Date | null } | null | undefined) {
  if (page?.deletedAt) throw new AppError("CONFLICT", "Restore this from Trash first.");
}

/** A locked page's body is read-only on screen, so the app's own actions don't write into it either (R36 S-3). */
export function requireUnlocked(page: { pageOptions?: { locked?: boolean } | null }) {
  if (page.pageOptions?.locked) throw new AppError("FORBIDDEN", "This page is locked. Unlock it first.");
}

export function requireUnlockedSchema(database: { pageOptions?: { dbLocked?: boolean } | null }) {
  if (database.pageOptions?.dbLocked) throw new AppError("FORBIDDEN", "This database is locked. Unlock it to edit columns.");
}

/**
 * Teamspace ids the person belongs to (live teamspaces only). React cache(): one query per render however many
 * helpers ask (a page render asked 5 times). Outside a render (server actions) cache() doesn't memoise, so an
 * action that changes membership still reads fresh rows.
 */
const teamspaceIdsOf = cache(async (userId: string): Promise<string[]> => {
  const rows = await db
    .select({ id: teamspaces.id })
    .from(teamspaceMembers)
    .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
    .where(and(eq(teamspaceMembers.userId, userId), isNull(teamspaces.archivedAt)));
  return rows.map((r) => r.id);
});
// 7.6, one role: a teamspace gives a guest nothing, whatever member rows exist, so every list built on this is empty for them.
export const myTeamspaceIds = async (user: CurrentUser): Promise<string[]> => (isClient(user) ? [] : teamspaceIdsOf(user.id));

/** SQL condition: the page is in one of my teamspaces or in my own My pages. */
function visibleTo(user: CurrentUser, tsIds: string[]) {
  const mine = and(isNull(pages.teamspaceId), eq(pages.ownerId, user.id));
  return tsIds.length ? or(inArray(pages.teamspaceId, tsIds), mine)! : mine!;
}

/** My role in a teamspace, or null if I'm not in it. */
export async function myRole(user: CurrentUser, teamspaceId: string): Promise<TeamspaceRole | null> {
  const [m] = await db.select({ role: teamspaceMembers.role }).from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.userId, user.id)));
  return m?.role ?? null;
}

const READ_ONLY = "You can view this teamspace but not edit it. Ask an owner to make you a member.";

/** A page with the levels it gets from each place, for the access rules in src/lib/access.ts. */
export type ChainRow = { id: string; parent_id: string | null; kind: string; access_restricted: boolean };

/** The page then its ancestors, closest first. */
export async function chainOf(pageId: string): Promise<ChainRow[]> {
  const rows = await db.execute<ChainRow & { depth: number }>(sql`
    with recursive up as (
      select id, parent_id, kind, access_restricted, 0 as depth from pages where id = ${pageId}
      union all
      select p.id, p.parent_id, p.kind, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select id, parent_id, kind, access_restricted, depth from up order by depth`);
  return [...rows];
}

/** Builds access chain nodes; a node is a row when the next one up is a table. */
export function toNodes(chain: ChainRow[], shares: { pageId: string; userId: string | null; teamspaceId: string | null; teamId?: string | null; level: Level; workspaceWide?: boolean }[]): ChainNode[] {
  return chain.map((c, i) => ({
    id: c.id,
    restricted: c.access_restricted,
    isRow: chain[i + 1]?.kind === "database",
    shares: shares.filter((s) => s.pageId === c.id).map((s) => ({ principal: s.workspaceWide ? "ws" : s.userId ? `user:${s.userId}` : s.teamId ? `team:${s.teamId}` : `ts:${s.teamspaceId}`, level: s.level })),
  }));
}

/** SQL: a share that hasn't ended (7.1 expiry). Every place that reads page_shares to decide access filters with this. */
export const shareLive = () =>
  and(
    or(isNull(schema.pageShares.expiresAt), sql`${schema.pageShares.expiresAt} > now()`),
    // A meeting's share can also end on its own row (older ones only there).
    sql`not exists (select 1 from meeting_share_scopes mss where mss.share_id = ${schema.pageShares.id} and mss.expires_at <= now())`,
  )!;

/**
 * Shares on these pages that apply to the person: to them, to a teamspace they're in, to a team (7.6 group) they're
 * in right now, or to anyone in the workspace (not for organisation guests). Expired shares are left out, which is how they stop working.
 */
function sharesFor(user: CurrentUser, tsIds: string[], pageIds?: string[], workspace = user.role !== "guest") {
  const s = schema.pageShares;
  // Live team membership, only teams of the person's own workspace: leaving or deleting a team ends the share at once.
  const myTeams = sql`${s.teamId} in (select tm.team_id from team_members tm join teams t on t.id = tm.team_id where tm.user_id = ${user.id} and t.workspace_id = ${user.workspaceId}${isClient(user) ? sql` and t.kind = 'clients'` : sql``})`;
  const mine = or(eq(s.userId, user.id), tsIds.length ? inArray(s.teamspaceId, tsIds) : undefined, myTeams, workspace ? eq(s.workspaceWide, true) : undefined)!;
  return db
    .select({ pageId: s.pageId, userId: s.userId, teamspaceId: s.teamspaceId, teamId: s.teamId, level: s.level, workspaceWide: s.workspaceWide, clientActions: s.clientActions })
    .from(s)
    .where(and(pageIds ? inArray(s.pageId, pageIds) : undefined, mine, shareLive()));
}

/**
 * The level a live link gives this signed-in person: only if they opened it with its token (/s/<token> records a
 * redemption), never from the page id alone. It is the page's own link, or its table's for a row that doesn't stop
 * inheriting. Organisation guests get it only where the organisation allows guests, capped at its client maximum.
 */
async function linkLevelFor(user: CurrentUser, chain: ChainRow[]): Promise<Level | null> {
  const ids = [chain[0].id, ...(chain[1]?.kind === "database" && !chain[0].access_restricted ? [chain[1].id] : [])];
  const l = schema.shareLinks;
  const rows = await db
    .select({ level: l.level })
    .from(l)
    .innerJoin(schema.shareLinkRedemptions, and(eq(schema.shareLinkRedemptions.linkId, l.id), eq(schema.shareLinkRedemptions.userId, user.id)))
    .where(and(inArray(l.pageId, ids), isNull(l.revokedAt), or(isNull(l.expiresAt), sql`${l.expiresAt} > now()`)));
  if (!rows.length) return null;
  const { orgSecurity } = await import("./org-security");
  const sec = await orgSecurity(user.workspaceId);
  if (!sec.publicLinks) return null;
  const top = rows.reduce<Level | null>((m, r) => maxLevel(m, r.level), null);
  if (user.role !== "guest") return top;
  if (!sec.allowGuests) return null;
  return top && !atLeast(sec.clientMaxLevel, top) ? sec.clientMaxLevel : top;
}

/**
 * The level a teamspace role gives. An organisation guest (client) never gets more than the organisation's client
 * maximum (Settings ▸ Security), whatever role the teamspace row says, and never keeps Full on restricted pages.
 */
async function teamspaceBase(user: CurrentUser, role: TeamspaceRole | null, memberLevel: Level | null = null): Promise<{ level: Level | null; keeps: boolean }> {
  let level = roleLevel(role);
  // 7.6 AC-3: a teamspace's default level caps what its non-owners get from the role (null = no cap, as before).
  if (level && memberLevel && role !== "owner" && !atLeast(memberLevel, level)) level = memberLevel;
  if (user.role !== "guest" || !level) return { level, keeps: role === "owner" };
  const { orgSecurity } = await import("./org-security");
  const { clientMaxLevel } = await orgSecurity(user.workspaceId);
  return { level: atLeast(clientMaxLevel, level) ? level : clientMaxLevel, keeps: false };
}

/**
 * 7.6 AC-6: what a client (a guest with a client company) gets. Only a share on exactly this page, to them or to a team
 * of theirs, capped at the client maximum and Comment (Q9). No teamspace role, "anyone in the workspace", inherited
 * share or link, and never a table or a row. Trashed pages give nothing. Kept apart from the member path on purpose.
 */
async function clientClamp(user: CurrentUser, shared: { level: Level; clientActions: string[] | null }[]) {
  const top = shared.reduce<Level | null>((m, r) => maxLevel(m, r.level), null);
  if (!top) return null;
  const { orgSecurity } = await import("./org-security");
  const max = (await orgSecurity(user.workspaceId)).clientMaxLevel;
  // Aman 22 Dec (PRD AC-7): a client comments when the share's "comment" box is ticked, not because of its level.
  const canComment = shared.some((r) => r.clientActions?.includes("comment")) && atLeast(max, "comment");
  return canComment ? "comment" : clientLevel("view", max);
}

/** The person's level on a page in their workspace (live or in Trash) and where it comes from; null level = no access. Once per render per page (cache). */
export const pageAccess = cache(async function pageAccess(user: CurrentUser, pageId: string) {
  const a = await pageRuleAccess(user, pageId);
  if (a?.page.kind !== "meeting") return a;
  // 7.3: reading a meeting's page follows the meeting's own access (ended and partial shares open nothing).
  const meeting = await (await import("./meetings/core")).meetingPageLevel(user.id, pageId);
  if (meeting === undefined) return a;
  // A member never gets less than the ordinary page rule gives; a null (ended or partial) closes it whatever that says.
  if (meeting && !isClient(user) && a.level && maxLevel(meeting, a.level) === a.level) return a;
  const level = meeting;
  const source: "owner" | "direct" | null = level ? (a.isOwner ? "owner" : "direct") : null;
  return { ...a, role: null, level, source, fromPageId: level ? pageId : undefined, canShare: level ? a.canShare : false, canDownload: canDownload(level, a.viewersCanDownload) };
});

/**
 * Moving, trashing and restoring. For a meeting's page these follow the ordinary page rule, as they always have (who may
 * read the notes doesn't decide who files them), except for someone whose share of the meeting has ended.
 */
export async function requireFiledPage(user: CurrentUser, pageId: string) {
  const a = await pageRuleAccess(user, pageId);
  if (a?.page.kind !== "meeting") return requirePage(user, pageId);
  const core = await import("./meetings/core");
  const ended = (await core.meetingPageLevel(user.id, pageId)) === null && !(await core.meetingAccess(user as never, pageId, { trashed: true }));
  if (!a.level || ended) throw new AppError("NOT_FOUND", NEED.view);
  if (!atLeast(a.level, "edit")) throw new AppError("FORBIDDEN", NEED.edit);
  return a.page;
}

/** The ordinary page rule alone. Read through pageAccess; only requireFiledPage asks this one. */
const pageRuleAccess = cache(async function pageRuleAccess(user: CurrentUser, pageId: string) {
  const [page] = await db.select().from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, user.workspaceId)));
  if (!page) return null;
  if (isClient(user)) {
    const [parent] = page.parentId ? await db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, page.parentId)) : [];
    const isTableOrRow = page.kind === "database" || parent?.kind === "database";
    const level = page.deletedAt || isTableOrRow ? null : await clientClamp(user, await sharesFor(user, [], [pageId], false));
    const owner = page.teamspaceId ? (page.pageOwnerId ?? page.createdBy) : page.ownerId;
    const source: "direct" | null = level ? "direct" : null;
    return { page, role: null, level, source, fromPageId: level ? pageId : undefined, editorsCanShare: page.editorsCanShare, viewersCanDownload: page.viewersCanDownload, canShare: false, canDownload: canDownload(level, page.viewersCanDownload), ownerId: owner, isOwner: false };
  }
  const [chain, tsIds] = await Promise.all([chainOf(pageId), myTeamspaceIds(user)]);
  const role = page.teamspaceId && tsIds.includes(page.teamspaceId) ? await myRole(user, page.teamspaceId) : null;
  const given = await sharesFor(user, tsIds, chain.map((c) => c.id));
  const above = chain.slice(1).filter((c) => c.kind === "meeting" && given.some((g) => g.pageId === c.id)).map((c) => c.id);
  const closed = above.length ? await (await import("./meetings/core")).closedMeetingPages(user.id, above) : null;
  const shares = closed ? given.filter((g) => !closed.has(g.pageId)) : given;
  const own = !page.teamspaceId && page.ownerId === user.id;
  const cap = role && page.teamspaceId ? (await db.select({ l: teamspaces.memberLevel }).from(teamspaces).where(eq(teamspaces.id, page.teamspaceId)))[0]?.l ?? null : null;
  const ts = await teamspaceBase(user, role, cap);
  let a = effectiveAccess({ chain: toNodes(chain, shares), base: own ? "full" : ts.level, keepsBase: own || ts.keeps, baseSource: own ? "owner" : "teamspace" });
  // 7.1: a live "Anyone with the link" lifts a signed-in member to the link's level, whatever their other access.
  const viaLink = page.deletedAt ? null : await linkLevelFor(user, chain);
  if (viaLink && atLeast(viaLink, "view") && (!a.level || maxLevel(a.level, viaLink) !== a.level)) a = { level: viaLink, source: "link" };
  // 7.1 settings: a row follows its table (either one turning a thing off, or on for sharing, counts).
  const table = chain[1]?.kind === "database" ? (await db.select({ e: pages.editorsCanShare, v: pages.viewersCanDownload }).from(pages).where(eq(pages.id, chain[1].id)))[0] : undefined;
  // A row follows its table's sharing rule (its own flag isn't settable); either can switch download off.
  const editorsCanShare = table ? table.e : page.editorsCanShare;
  const viewersCanDownload = page.viewersCanDownload && (table?.v ?? true);
  const owner = page.teamspaceId ? (page.pageOwnerId ?? page.createdBy) : page.ownerId;
  return { page, role, ...a, editorsCanShare, viewersCanDownload, canShare: canShare(a.level, editorsCanShare), canDownload: canDownload(a.level, viewersCanDownload), ownerId: owner, isOwner: owner === user.id };
});

/** Shares grouped by page, in the order given: a chain reads its own nodes' shares, never the whole list. */
function byPageId<T extends { pageId: string }>(shares: T[]) {
  const out = new Map<string, T[]>();
  for (const g of shares) {
    const list = out.get(g.pageId);
    if (list) list.push(g);
    else out.set(g.pageId, [g]);
  }
  return out;
}

type LevelRow = { id: string; parentId: string | null; teamspaceId: string | null; ownerId?: string | null; kind: string; accessRestricted: boolean; deletedAt?: Date | null };

/**
 * `rows` plus every ancestor missing from it. A list that leaves some pages out (table rows, meetings, trash) would
 * otherwise judge the pages under them on a cut-off chain and miss the restriction above. No query when none is missing.
 */
async function withAncestors(user: CurrentUser, rows: LevelRow[], only?: Set<string>): Promise<LevelRow[]> {
  if ((only && !only.size) || whole.has(rows)) return rows;
  const have = new Set<string>();
  for (const r of rows) have.add(r.id);
  const gone = new Set<string>();
  for (const r of rows) if (r.parentId && !have.has(r.parentId)) gone.add(r.parentId);
  if (!gone.size) return (whole.add(rows), rows);
  const missing = [...gone];
  const up = await db.execute<{ id: string; parentId: string | null; kind: string; accessRestricted: boolean }>(sql`
    with recursive up as (
      select id, parent_id, kind, access_restricted from pages where workspace_id = ${user.workspaceId} and id in (select jsonb_array_elements_text(${JSON.stringify(missing)}::jsonb)::uuid)
      union
      select p.id, p.parent_id, p.kind, p.access_restricted from pages p join up on p.id = up.parent_id where p.workspace_id = ${user.workspaceId}
    ) select id, parent_id as "parentId", kind, access_restricted as "accessRestricted" from up`);
  const all = [...rows, ...[...up].filter((r) => !have.has(r.id)).map((r) => ({ ...r, teamspaceId: null }))];
  whole.add(all);
  return all;
}
/** Lists that already hold their ancestors, so a list read once isn't gone through again. */
const whole = new WeakSet<LevelRow[]>();

/**
 * Levels for many pages at once (the sidebar). Ancestors that aren't in `rows` are read here (withAncestors).
 * `only` answers for those ids alone.
 * ponytail: walks each page's chain in memory; fine for tens of thousands of pages.
 */
/** What the levels of one person's pages are worked out from, apart from the pages themselves. */
async function levelContext(user: CurrentUser, workspace?: boolean) {
  const tsIds = await myTeamspaceIds(user);
  const [shares, roles] = await Promise.all([
    sharesFor(user, tsIds, undefined, workspace === false ? false : undefined),
    tsIds.length ? db.select({ id: teamspaceMembers.teamspaceId, role: teamspaceMembers.role, cap: teamspaces.memberLevel }).from(teamspaceMembers).innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId)).where(and(eq(teamspaceMembers.userId, user.id), inArray(teamspaceMembers.teamspaceId, tsIds))) : [],
  ]);
  const bases = new Map<string, { level: Level | null; keeps: boolean }>();
  for (const r of roles) bases.set(r.id, await teamspaceBase(user, r.role, r.cap));
  return { byPage: byPageId(shares), bases };
}

/** `context`: the person's shares and roles already read, for a caller that asks many times. */
export async function pageLevels(user: CurrentUser, given: LevelRow[], opts: { workspace?: boolean; only?: Set<string>; context?: Awaited<ReturnType<typeof levelContext>> } = {}) {
  const asked = opts.only ? given.filter((r) => opts.only!.has(r.id)) : given;
  if (!asked.length) return new Map<string, Level | null>();
  const rows = await withAncestors(user, given, opts.only);
  if (isClient(user)) {
    // 7.6 AC-6: exact shares only, as in pageAccess.
    const exact = byPageId(await sharesFor(user, [], undefined, false));
    const kinds = new Map(rows.map((r) => [r.id, r.kind]));
    const out = new Map<string, Level | null>();
    for (const r of asked) {
      const none = r.deletedAt || r.kind === "database" || (r.parentId && kinds.get(r.parentId) === "database");
      out.set(r.id, none ? null : await clientClamp(user, exact.get(r.id) ?? []));
    }
    return meetingLevels(user, asked, out);
  }
  const { byPage, bases } = opts.context ?? (await levelContext(user, opts.workspace));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const meetingIds = rows.filter((r) => r.kind === "meeting" && byPage.has(r.id)).map((r) => r.id);
  // Only meetings with something under them here: the meeting's own row is settled by meetingLevels.
  const parents = new Set(meetingIds.length ? rows.map((r) => r.parentId) : []);
  const under = meetingIds.filter((id) => parents.has(id));
  const closed = under.length ? await (await import("./meetings/core")).closedMeetingPages(user.id, under) : new Set<string>();
  // Most pages have no share and no restriction anywhere above them: their level is their home's, without walking the chain
  // for each. `plain` remembers that per page.
  const plain = new Map<string, boolean>();
  const isPlain = (start: (typeof rows)[number]) => {
    // The usual case, without a list to build: nothing on the page itself, and its parent is already settled (or it has none).
    if (!start.accessRestricted && !byPage.has(start.id)) {
      const up = start.parentId && byId.has(start.parentId) ? plain.get(start.parentId) : true;
      if (up !== undefined) return (plain.set(start.id, up), up);
    }
    const path: string[] = [];
    let answer = true;
    for (let c: typeof start | undefined = start; c; c = c.parentId ? byId.get(c.parentId) : undefined) {
      const known = plain.get(c.id);
      if (known !== undefined) {
        answer = known;
        break;
      }
      plain.set(c.id, false); // until settled, so a parent loop is never called plain
      path.push(c.id);
      if (c.accessRestricted || byPage.has(c.id)) {
        answer = false;
        break;
      }
    }
    for (const id of path) plain.set(id, answer);
    return answer;
  };
  const out = new Map<string, Level | null>();
  for (const r of asked) {
    const ts = (r.teamspaceId ? bases.get(r.teamspaceId) : undefined) ?? { level: null, keeps: false };
    const own = !r.teamspaceId && r.ownerId === user.id;
    if (isPlain(r)) {
      out.set(r.id, own ? "full" : ts.level);
      continue;
    }
    const chain: ChainRow[] = [];
    for (let c: typeof r | undefined = r; c && chain.length < 100; c = c.parentId ? byId.get(c.parentId) : undefined)
      chain.push({ id: c.id, parent_id: c.parentId, kind: c.kind, access_restricted: c.accessRestricted });
    const counted = chain.flatMap((c) => (c.id !== r.id && closed.has(c.id) ? [] : (byPage.get(c.id) ?? [])));
    out.set(r.id, effectiveAccess({ chain: toNodes(chain, counted), base: own ? "full" : ts.level, keepsBase: own || ts.keeps }).level);
  }
  return meetingLevels(user, asked, out);
}

/** Meeting pages in `rows` get the meeting's rule. Only those the person could open either way are looked at one by one. */
async function meetingLevels(user: CurrentUser, rows: { id: string; kind: string }[], out: Map<string, Level | null>) {
  const ids = rows.filter((r) => r.kind === "meeting").map((r) => r.id);
  if (!ids.length) return out;
  const M = await import("./meetings/core");
  const [me] = await db.select().from(users).where(eq(users.id, user.id));
  const listed = new Set(me ? await M.filterVisibleMeetings(me, ids) : []);
  const asked = ids.filter((id) => listed.has(id) || out.get(id));
  const levels = await M.meetingPageLevels(user.id, asked);
  for (const id of asked) {
    const level = levels.get(id);
    if (level !== undefined) out.set(id, level && !isClient(user) ? maxLevel(out.get(id) ?? null, level) : level);
  }
  return out;
}

/** The level of the page's live public link (not revoked, not expired), or null. */
export async function liveLinkLevel(pageId: string) {
  const l = schema.shareLinks;
  const [link] = await db.select({ level: l.level }).from(l).where(and(eq(l.pageId, pageId), isNull(l.revokedAt), or(isNull(l.expiresAt), sql`${l.expiresAt} > now()`))).limit(1);
  return (link?.level as LinkLevel | undefined) ?? null;
}

export const NOT_ALLOWED_DOWNLOAD = "The owner turned off downloading, printing and copying for viewers and commenters.";

/** 7.1: a page the person may open and may export, print or copy. */
export async function requireDownload(user: CurrentUser, pageId: string) {
  const a = await pageAccess(user, pageId);
  if (!a?.level) throw new AppError("NOT_FOUND", NEED.view);
  if (!a.canDownload) throw new AppError("FORBIDDEN", NOT_ALLOWED_DOWNLOAD);
  return a.page;
}

/** 7.1: a page the person may change sharing on (Full access, or Editor when editors may share). */
export async function requireSharer(user: CurrentUser, pageId: string) {
  const a = await pageAccess(user, pageId);
  if (!a?.level) throw new AppError("NOT_FOUND", NEED.view);
  if (!a.canShare) throw new AppError("FORBIDDEN", a.level === "edit" ? "The owner has turned off editors changing permissions and sharing." : NEED.full);
  return a;
}

const NEED: Record<Level, string> = {
  view: "This page doesn't exist or you can't open it.",
  comment: "You can view this page but not comment on it. Ask someone with Full access for Can comment.",
  edit: "You can't edit this page. Ask someone with Full access to give you Can edit.",
  full: "Only people with Full access can do this.",
};

/**
 * Loads a page the person may open, live or in Trash, and checks their level (src/lib/access.ts).
 * `need` defaults to "edit", so a new caller fails closed: read-only callers pass "view", comment writes
 * "comment", and sharing "full".
 */
export async function requirePage(user: CurrentUser, pageId: string, need: Level = "edit") {
  const a = await pageAccess(user, pageId);
  if (!a?.level) throw new AppError("NOT_FOUND", NEED.view);
  if (!atLeast(a.level, need)) throw new AppError("FORBIDDEN", NEED[need]);
  return a.page;
}

export async function requireTeamspace(user: CurrentUser, teamspaceId: string, need: "view" | "edit" = "edit") {
  // The shared gate: no guest or client reads or writes through a teamspace, at any "Clients can at most" level.
  if (isClient(user) && need === "edit") throw new AppError("FORBIDDEN", READ_ONLY);
  if (!(await myTeamspaceIds(user)).includes(teamspaceId)) throw new AppError("FORBIDDEN", "You're not in this teamspace.");
  const role = need === "edit" ? await myRole(user, teamspaceId) : null;
  if (need === "edit" && !canEdit(role)) throw new AppError("FORBIDDEN", READ_ONLY);
  // 7.6 AC-3: a teamspace default below Can edit stops its non-owners creating content there (null cap = as before).
  if (need === "edit" && role !== "owner") {
    const [t] = await db.select({ l: teamspaces.memberLevel }).from(teamspaces).where(eq(teamspaces.id, teamspaceId));
    if (t?.l && !atLeast(t.l, "edit")) throw new AppError("FORBIDDEN", READ_ONLY);
  }
}

/** Settings and people of a teamspace: its owners and organisation owners/admins only (src/server/teamspace-access.ts). */
export async function requireTeamspaceManager(user: CurrentUser, teamspaceId: string, people = false) {
  const err = await manageTeamspaceError(user, teamspaceId, undefined, people);
  if (err) throw new AppError("FORBIDDEN", err);
}

/** A saved template (page or table) is renamed by the person who saved it or an organisation owner/admin. */
export const requireTemplateEditor = (user: CurrentUser, createdBy: string) => {
  if (createdBy !== user.id && !canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only the person who saved this template, or an admin, can rename it.");
};

export { emailFor };

/** SQL condition: the page isn't a database row (rows show inside their table, not in page trees). */
const notARow = sql`not exists (select 1 from pages db where db.id = ${pages.parentId} and db.kind = 'database')`;
/** SQL condition: omit synced-block hidden pages, meetings (they live in Meetings, 7.3) and inline tables embedded inside another page. */
const notHiddenKind = sql`${pages.kind} not in ('synced', 'meeting') and not (${pages.kind} = 'database' and coalesce(${pages.props}->>'inline', '') = 'true')`;

/**
 * Of these pages, the ids the person can open (live or in Trash). Shares and restricted pages count, so a title never
 * reaches someone who couldn't open the page. Loads only these pages and their ancestors.
 */
export async function openPageIds(user: CurrentUser, ids: string[]) {
  if (!ids.length) return new Set<string>();
  // `union` drops repeats, so shared ancestors are read once and a parent loop ends.
  const rows = await db.execute<{ id: string; parentId: string | null; teamspaceId: string | null; ownerId: string | null; kind: string; accessRestricted: boolean; deletedAt: string | null }>(sql`
    with recursive up as (
      select id, parent_id, teamspace_id, owner_id, kind, access_restricted, deleted_at from pages
        where workspace_id = ${user.workspaceId} and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)::uuid)
      union
      select p.id, p.parent_id, p.teamspace_id, p.owner_id, p.kind, p.access_restricted, p.deleted_at from pages p join up on p.id = up.parent_id
        where p.workspace_id = ${user.workspaceId}
    ) select id, parent_id as "parentId", teamspace_id as "teamspaceId", owner_id as "ownerId", kind, access_restricted as "accessRestricted", deleted_at as "deletedAt" from up`);
  const levels = await pageLevels(user, [...rows] as unknown as Parameters<typeof pageLevels>[1], { only: new Set(ids) });
  return new Set(ids.filter((id) => levels.get(id)));
}

/*
 * The sidebar tree, sent from the top: whole levels until about SIDEBAR.pages pages, so a normal organisation gets all of
 * it at once. A page whose pages weren't sent is listed in `more` and fetched when it is opened (sidebarBranches).
 * Rights are worked out only for the pages looked at, by the same rule as for all of them (pageLevels).
 */
export const SIDEBAR = { pages: 1000 };

type Bone = { id: string; parentId: string | null; teamspaceId: string | null; ownerId: string | null; kind: string; accessRestricted: boolean };
const ids = (list: string[]) => sql`(select jsonb_array_elements_text(${JSON.stringify(list)}::jsonb)::uuid)`;

/**
 * Where every page the tree can show sits (live, not a row, not a hidden kind), without titles: enough to walk the tree
 * from the top and judge only what is walked over. Titles are read afterwards, for the pages sent.
 */
const skeleton = cache(function skeleton(user: CurrentUser): Promise<Bone[]> {
  // The tree and "Shared with me" are worked out side by side: one read between them.
  let read = reading.get(user);
  if (!read) reading.set(user, (read = readSkeleton(user).finally(() => reading.delete(user))));
  return read;
});
const reading = new WeakMap<CurrentUser, Promise<Bone[]>>();
async function readSkeleton(user: CurrentUser): Promise<Bone[]> {
  const rows = await db.execute<Bone>(sql`
    select id, parent_id as "parentId", teamspace_id as "teamspaceId", owner_id as "ownerId", kind, access_restricted as "accessRestricted"
    from ${pages} where ${pages.workspaceId} = ${user.workspaceId} and ${pages.deletedAt} is null and ${notHiddenKind} and ${notARowIn(user.workspaceId)}`);
  return [...rows];
}

async function sidebarTree(user: CurrentUser, tsIds: string[], want: { open: string[]; active: string | null } | null) {
  const client = isClient(user);
  const bones = await skeleton(user);
  const byId = new Map(bones.map((p) => [p.id, p]));
  const kids = new Map<string, Bone[]>();
  for (const p of bones) if (p.parentId) (kids.get(p.parentId) ?? kids.set(p.parentId, []).get(p.parentId)!).push(p);
  // The pages above that the tree never shows (rows, meetings, inline tables, Trash) still pass rights down.
  const chains = await withAncestors(user, bones);
  const context = client ? undefined : await levelContext(user);
  const levels = new Map<string, Level | null>();
  const judge = async (list: Bone[]) => {
    const fresh = new Set(list.filter((p) => !levels.has(p.id)).map((p) => p.id));
    if (fresh.size) for (const [id, l] of await pageLevels(user, chains as Bone[], { only: fresh, context })) levels.set(id, l);
  };
  const open = (id: string | null | undefined) => Boolean(id && levels.get(id));
  const inSidebar = (p: Bone) => (p.teamspaceId ? tsIds.includes(p.teamspaceId) : p.ownerId === user.id);

  // Pages that can sit at the top of a home although they hang somewhere: the ones shared with me, and those under hidden pages.
  const shares = await sharesFor(user, tsIds, undefined, client ? false : undefined);
  const apart = [...new Set([...shares.map((x) => x.pageId), ...(client ? [] : bones.filter((p) => p.parentId && !byId.has(p.parentId)).map((p) => p.id))])].flatMap((id) => byId.get(id) ?? []);
  await judge(apart.flatMap((p) => [p, ...(byId.get(p.parentId ?? "") ? [byId.get(p.parentId!)!] : [])]));
  const hangsFree = (p: Bone) => !(p.parentId && byId.has(p.parentId) && open(p.parentId));

  const sent = new Map<string, string | null>();
  const send = (p: Bone, under: string | null) => void (open(p.id) && !sent.has(p.id) && sent.set(p.id, under));
  /** Pages whose own pages have all been looked at. */
  const done = new Set<string>();
  const children = async (parents: string[]) => {
    const rows = parents.flatMap((id) => kids.get(id) ?? []);
    await judge(rows);
    for (const id of parents) done.add(id);
    for (const r of rows) send(r, r.parentId);
  };

  if (want) {
    // The pages asked for, and the way down to the current one.
    const path: Bone[] = [];
    for (let c = byId.get(byId.get(want.active ?? "")?.parentId ?? ""); c && path.length < 100; c = byId.get(c.parentId ?? "")) path.push(c);
    const asked = [...new Set([...want.open.flatMap((id) => byId.get(id) ?? []), ...path])];
    await judge(asked);
    await children(asked.filter((p) => open(p.id)).map((p) => p.id));
  } else if (client) {
    // A client has exactly the pages shared with them.
    for (const p of apart) if (inSidebar(p)) send(p, hangsFree(p) ? null : p.parentId);
  } else {
    const tops = bones.filter((p) => !p.parentId && inSidebar(p));
    await judge(tops);
    for (const p of tops) send(p, null);
    for (const p of apart) if (inSidebar(p) && hangsFree(p)) send(p, null);
    // Level by level. The last one may pass the mark by half; a bigger one waits to be opened.
    let level = [...sent.keys()];
    while (level.length && sent.size < SIDEBAR.pages) {
      const before = sent.size;
      const next = level.reduce((n, id) => n + (kids.get(id)?.length ?? 0), 0);
      // A home that fits altogether goes whole, however its levels fall.
      if (next > SIDEBAR.pages * 1.5 - before && bones.filter(inSidebar).length > SIDEBAR.pages * 1.5) break;
      await children(level);
      level = [...sent.keys()].slice(before);
    }
  }

  // Which sent pages have pages of their own still to fetch.
  const more = new Set<string>();
  if (!client) {
    const closed: Bone[] = [];
    for (const id of sent.keys()) {
      if (done.has(id)) continue;
      const own = kids.get(id);
      // A page under an open one opens too unless it stops inheriting; only where all of them do is each one judged.
      if (own?.some((p) => !p.accessRestricted)) more.add(id);
      else if (own) closed.push(...own);
    }
    await judge(closed);
    for (const p of closed) if (open(p.id)) more.add(p.parentId!);
  }

  const faces = await pageFaces([...sent.keys()]);
  return {
    pages: [...sent].flatMap(([id, under]) => {
      const face = faces.get(id);
      return face ? [{ ...face, parentId: under, teamspaceId: byId.get(id)!.teamspaceId, canEdit: atLeast(levels.get(id), "edit") }] : [];
    }),
    more: [...more],
  };
}

/** Title, icon and place of the pages that are sent. */
async function pageFaces(list: string[]) {
  const rows = list.length ? await db.select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, position: pages.position, kind: pages.kind }).from(pages).where(sql`${pages.id} in ${ids(list)}`) : [];
  return new Map(rows.map((p) => [p.id, p]));
}

/**
 * "Shared with me": the pages someone gave me or a teamspace of mine that sit outside my homes, not everything "Anyone
 * in the workspace" opens. Only those, and pages hanging under one the tree never shows (which can carry a share down
 * from above), are judged. The sidebar and Home both ask; once a request.
 */
export const sharedWithMe = cache(async function sharedWithMe(user: CurrentUser) {
  const small = await smallTree(user);
  if (small) return small.shared;
  const tsIds = await myTeamspaceIds(user);
  const client = isClient(user);
  const [bones, shares] = await Promise.all([skeleton(user), sharesFor(user, tsIds, undefined, client ? false : undefined)]);
  const given = new Set(shares.map((x) => x.pageId));
  const byId = new Map(bones.map((p) => [p.id, p]));
  // A client has exactly what was shared.
  const found = bones.filter((p) => !(p.teamspaceId ? tsIds.includes(p.teamspaceId) : p.ownerId === user.id) && (given.has(p.id) || (!client && p.parentId && !byId.has(p.parentId))));
  if (!found.length) return [];
  const asked = [...found, ...found.flatMap((p) => byId.get(p.parentId ?? "") ?? [])];
  const chains = (await withAncestors(user, asked)) as Bone[];
  const levels = await pageLevels(user, chains, { only: new Set(asked.map((p) => p.id)) });
  const outside = found.filter((p) => levels.get(p.id) && !(p.parentId && byId.has(p.parentId) && levels.get(p.parentId)));
  if (!outside.length) return [];
  const direct = await pageLevels(user, chains, { workspace: false, only: new Set(outside.map((p) => p.id)) });
  const faces = await pageFaces(outside.filter((p) => direct.get(p.id)).map((p) => p.id));
  return [...faces.values()];
});

/** The pages under the branches a person has open, and down to the current page, for the parts not sent at first. */
export async function sidebarBranches(user: CurrentUser, openIds: string[], active: string | null) {
  const { pages: list, more } = await sidebarTree(user, await myTeamspaceIds(user), { open: openIds, active });
  return { pages: list, more };
}

/** Once per render: the app shell and Home's "Shared with me" read the same lists. */
export const getSidebar = cache(async function getSidebar(user: CurrentUser) {
  const tsIds = await myTeamspaceIds(user);
  const [tsRows, tree, favRows, people, cantCreate] = await Promise.all([
    tsIds.length
      ? db
          .select({ id: teamspaces.id, name: teamspaces.name, iconEmoji: teamspaces.iconEmoji, iconUrl: teamspaces.iconUrl, position: teamspaceMembers.sidebarPosition, showProgress: teamspaces.showProgress, role: teamspaceMembers.role })
          .from(teamspaces)
          .innerJoin(teamspaceMembers, and(eq(teamspaceMembers.teamspaceId, teamspaces.id), eq(teamspaceMembers.userId, user.id)))
          .where(inArray(teamspaces.id, tsIds))
      : [],
    smallTree(user).then(async (small) => {
      if (small) return small;
      const [tree, shared] = await Promise.all([sidebarTree(user, tsIds, null), sharedWithMe(user)]);
      return { ...tree, shared };
    }),
    db
      .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, kind: pages.kind, position: favorites.position })
      .from(favorites)
      .innerJoin(pages, eq(pages.id, favorites.pageId))
      .where(and(eq(favorites.userId, user.id), isNull(pages.deletedAt), visibleTo(user, tsIds))),
    // The sidebar People group: drag them onto a teamspace from any page. Also the @mention list (names only for guests).
    db
      .select({ id: users.id, name: users.name, jobTitle: users.jobTitle, email: emailFor(user) })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true)))
      .orderBy(asc(users.name)),
    createTeamspaceError(user),
  ]);
  const capManage = await hasCapability(user, "manage_teamspace_settings"); // 7.6 AC-20: a Member's custom role adds this
  // A favourite stays listed only while I can open it.
  const openFavs = await openPageIds(user, favRows.map((f) => f.id));
  return {
    /** `canManage`/`canManagePeople`: teamspace owner, or organisation owner/admin. `canManageSettings`: the same, or the manage_teamspace_settings capability. */
    teamspaces: tsRows.map(({ role, ...t }) => ({ ...t, canManage: canManageTeamspace(user.role, role), canManageSettings: canManageTeamspace(user.role, role) || capManage, canManagePeople: canManageTeamspace(user.role, role), canEdit: canEdit(role) })),
    pages: tree.pages,
    /** Sent pages whose own pages are fetched when opened. */
    more: tree.more,
    meId: user.id,
    /** Organisation owner/admin: may archive a teamspace (updateOrgTeamspace). */
    isAdmin: canManageOrg(user.role),
    shared: tree.shared,
    favorites: favRows.filter((f) => openFavs.has(f.id)),
    people,
    /** Why "+ New teamspace" is off for me (Security ▸ Who can create teamspaces), or null. */
    cantCreateTeamspace: cantCreate,
    /** Organisation guests don't get the People page. */
    guest: user.role === "guest",
  };
});

/** Every page of my sidebar at once, for the places that need the whole list (the @ and link picker, capture). */
export async function allSidebarPages(user: CurrentUser) {
  const [tsIds, rows] = await Promise.all([myTeamspaceIds(user), listedPages(user)]);
  return (await inMyHomes(user, tsIds, rows)).pages;
}

/** Every page the tree can show, with its title, read in one go; `limit` stops early. */
const listedPages = (user: CurrentUser, limit?: number) => {
  const query = db
    .select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, title: pages.title, iconEmoji: pages.iconEmoji, position: pages.position, kind: pages.kind, accessRestricted: pages.accessRestricted })
    .from(pages)
    .where(and(isNull(pages.deletedAt), eq(pages.workspaceId, user.workspaceId), notARow, notHiddenKind));
  return limit ? query.limit(limit) : query;
};

/** 7.6: keep the pages of my homes that I can open. A page whose parent I can't open shows at the top of its home. */
async function inMyHomes(user: CurrentUser, tsIds: string[], rows: Awaited<ReturnType<typeof listedPages>>) {
  const levels = await pageLevels(user, rows);
  const openIds = new Set(rows.filter((p) => levels.get(p.id)).map((p) => p.id));
  const mine = (p: (typeof rows)[number]) => (p.teamspaceId ? tsIds.includes(p.teamspaceId) : p.ownerId === user.id);
  return {
    openIds,
    mine,
    pages: rows
      .filter((p) => openIds.has(p.id) && mine(p))
      .map(({ ownerId: _o, accessRestricted: _r, ...p }) => ({ ...p, canEdit: atLeast(levels.get(p.id), "edit"), parentId: p.parentId && openIds.has(p.parentId) ? p.parentId : null })),
  };
}

/**
 * An organisation with no more pages than one step of the sidebar: all of it and "Shared with me" from one read, which is
 * faster than walking the tree and lists the same (sidebar-tree.db.test.ts holds both against each other). Else null.
 */
const smallTree = cache(async function smallTree(user: CurrentUser) {
  const [tsIds, rows] = await Promise.all([myTeamspaceIds(user), listedPages(user, SIDEBAR.pages + 1)]);
  if (rows.length > SIDEBAR.pages) return null;
  const all = await inMyHomes(user, tsIds, rows);
  const outside = rows.filter((p) => !all.mine(p) && all.openIds.has(p.id) && !(p.parentId && all.openIds.has(p.parentId)));
  const direct = outside.length ? await pageLevels(user, rows, { workspace: false, only: new Set(outside.map((p) => p.id)) }) : null;
  const shared = outside.filter((p) => direct!.get(p.id)).map((p) => ({ id: p.id, title: p.title, iconEmoji: p.iconEmoji, position: p.position, kind: p.kind }));
  return { pages: all.pages, more: [] as string[], shared };
});

export type Sidebar = Awaited<ReturnType<typeof getSidebar>>;

/** Everything the teamspace overview (/t/[id]) shows, plus the workspace people who could join. */
export async function getTeamspaceOverview(user: CurrentUser, teamspaceId: string) {
  await requireTeamspace(user, teamspaceId, "view");
  const [[teamspace], members, pageRows, resources, people, teams] = await Promise.all([
    db.select().from(teamspaces).where(eq(teamspaces.id, teamspaceId)),
    db
      .select({ userId: users.id, teamspaceId: teamspaceMembers.teamspaceId, name: users.name, email: emailFor(user), jobTitle: users.jobTitle, role: teamspaceMembers.role, title: teamspaceMembers.title })
      .from(teamspaceMembers)
      .innerJoin(users, eq(users.id, teamspaceMembers.userId))
      .where(eq(teamspaceMembers.teamspaceId, teamspaceId))
      .orderBy(asc(users.name)),
    db
      .select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, title: pages.title, iconEmoji: pages.iconEmoji, position: pages.position, lastEditedAt: pages.lastEditedAt, kind: pages.kind })
      .from(pages)
      .where(and(eq(pages.teamspaceId, teamspaceId), isNull(pages.deletedAt), notARow, notHiddenKind)),
    db
      .select({ id: teamspaceResources.id, title: teamspaceResources.title, url: teamspaceResources.url })
      .from(teamspaceResources)
      .where(eq(teamspaceResources.teamspaceId, teamspaceId))
      .orderBy(sql`${teamspaceResources.position} collate "C"`),
    db
      .select({ id: users.id, name: users.name, email: emailFor(user), jobTitle: users.jobTitle })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true)))
      .orderBy(asc(users.name)),
    teamsForTeamspace(user, teamspaceId),
  ]);
  const capManage = await hasCapability(user, "manage_teamspace_settings"); // 7.6 AC-20: a Member's custom role adds this
  const memberIds = new Set(members.map((m) => m.userId));
  const open = await openPageIds(user, pageRows.map((p) => p.id));
  const visible = pageRows.filter((p) => open.has(p.id));
  return {
    teamspace,
    /** I may change its name, icon, access and people (teamspace owner, or organisation owner/admin). */
    canManage: canManageTeamspace(user.role, members.find((m) => m.userId === user.id)?.role),
    // Aman 22 Dec: settings follow the custom-role capability too; people controls never do (the server refuses a capability holder there).
    canManageSettings: canManageTeamspace(user.role, members.find((m) => m.userId === user.id)?.role) || capManage,
    canManagePeople: canManageTeamspace(user.role, members.find((m) => m.userId === user.id)?.role),
    /** The organisation's teams, for "Add a team" in Add people. */
    teams,
    members,
    pages: visible,
    stats: pageStats(visible),
    recent: visible
      .filter((p) => p.lastEditedAt)
      .sort((a, b) => b.lastEditedAt!.getTime() - a.lastEditedAt!.getTime())
      .slice(0, 5),
    resources,
    candidates: people.filter((p) => !memberIds.has(p.id)),
  };
}
export type TeamspaceOverview = Awaited<ReturnType<typeof getTeamspaceOverview>>;

/** Page plus its breadcrumb: home (teamspace or My pages), then every ancestor. Cached per render: the page and its generateMetadata both ask. */
export const getPage = cache(async function getPage(user: CurrentUser, pageId: string) {
  const access = await pageAccess(user, pageId);
  if (!access?.level) throw new AppError("NOT_FOUND", NEED.view);
  const { page } = access;
  const ancestors = await db.execute<{ id: string; title: string; icon_emoji: string | null; depth: number }>(sql`
    with recursive up as (
      select id, parent_id, title, icon_emoji, 0 as depth from pages where id = ${page.parentId}
      union all
      select p.id, p.parent_id, p.title, p.icon_emoji, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select id, title, icon_emoji, depth from up order by depth desc`);
  // A parent the reader can't open is left out: its title is not theirs to see.
  const openCrumbs = await openPageIds(user, [...ancestors].map((a) => a.id));
  const [home] = page.teamspaceId
    ? await db
        // A private teamspace is not named to someone outside it: a page shared out of it has no home in the breadcrumb.
        .select({
          name: access.role ? teamspaces.name : sql<string>`case when ${teamspaces.visibility} = 'private' then '' else ${teamspaces.name} end`,
          iconEmoji: access.role ? teamspaces.iconEmoji : sql<string | null>`case when ${teamspaces.visibility} = 'private' then null else ${teamspaces.iconEmoji} end`,
          iconUrl: access.role ? teamspaces.iconUrl : sql<string | null>`case when ${teamspaces.visibility} = 'private' then null else ${teamspaces.iconUrl} end`,
        })
        .from(teamspaces)
        .where(eq(teamspaces.id, page.teamspaceId))
    : [{ name: "My pages", iconEmoji: null, iconUrl: null }];
  const [fav] = await db.select({ p: favorites.pageId }).from(favorites).where(and(eq(favorites.userId, user.id), eq(favorites.pageId, pageId)));
  return {
    page,
    home,
    crumbs: [...ancestors].filter((a) => openCrumbs.has(a.id)).map((a) => ({ id: a.id, title: a.title, iconEmoji: a.icon_emoji })),
    isFavorite: Boolean(fav),
    /** My teamspace role; null for My pages. */
    role: access.role,
    /** My level on this page (src/lib/access.ts). */
    level: access.level,
    /** The page's live "anyone with the link" level, for the 7.6.12 banner. */
    publicLink: await liveLinkLevel(page.id),
  };
});

/**
 * A person's card (/people/[id] and PersonPanel): who they are, the teamspaces we share with their role
 * there, and the pages they last edited that I can see.
 * ponytail: lists only teamspaces I'm in too; open teamspaces I haven't joined come with 7.6 discovery.
 */
export async function getPersonProfile(user: CurrentUser, personId: string) {
  const [person] = await db
    .select({ id: users.id, name: users.name, email: emailFor(user), jobTitle: users.jobTitle, employeeId: users.employeeId, active: users.active })
    .from(users)
    .where(and(eq(users.id, personId), eq(users.workspaceId, user.workspaceId)));
  if (!person) return null;
  // 7.6: a guest or client sees a name only: no job title, employee id, shared teamspaces or recent pages.
  if (user.role === "guest") return { person: { ...person, email: null, jobTitle: null, employeeId: null }, teamspaces: [], recent: [] };
  const tsIds = await myTeamspaceIds(user);
  const [memberships, recent] = await Promise.all([
    tsIds.length
      ? db
          .select({ id: teamspaces.id, name: teamspaces.name, iconEmoji: teamspaces.iconEmoji, iconUrl: teamspaces.iconUrl, role: teamspaceMembers.role, title: teamspaceMembers.title })
          .from(teamspaceMembers)
          .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
          .where(and(eq(teamspaceMembers.userId, personId), inArray(teamspaces.id, tsIds)))
          .orderBy(asc(teamspaces.name))
      : [],
    db
      .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, lastEditedAt: pages.lastEditedAt })
      .from(pages)
      .where(and(eq(pages.lastEditedBy, personId), isNull(pages.deletedAt), visibleTo(user, tsIds), notARow, notHiddenKind))
      .orderBy(desc(pages.lastEditedAt))
      .limit(100),
  ]);
  const open = await openPageIds(user, recent.map((p) => p.id));
  return { person, teamspaces: memberships, recent: recent.filter((p) => open.has(p.id)).slice(0, 8) };
}
export type PersonProfile = NonNullable<Awaited<ReturnType<typeof getPersonProfile>>>;

/** Trash roots I can see, newest first. */
export async function listTrash(user: CurrentUser) {
  const tsIds = await myTeamspaceIds(user);
  const roots = await db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, deletedAt: pages.deletedAt, teamspace: teamspaces.name })
    .from(pages)
    .leftJoin(teamspaces, eq(teamspaces.id, pages.teamspaceId))
    // L9: a synced block's hidden page is never a Trash entry of its own (it goes and comes back with its host page).
    .where(and(isNotNull(pages.deletedAt), sql`${pages.trashRootId} = ${pages.id}`, sql`${pages.kind} <> 'synced'`, visibleTo(user, tsIds)))
    .orderBy(desc(pages.deletedAt));
  const open = await openPageIds(user, roots.map((p) => p.id));
  return roots.filter((p) => open.has(p.id));
}

/** Last sibling key in a home and parent, compared byte-wise like the client does. Pass `q` = a transaction to read inside it. */
export async function lastSiblingPosition(home: { teamspaceId: string | null; ownerId: string | null }, parentId: string | null, q: Pick<typeof db, "select"> = db) {
  const rows = await q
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
    .limit(20);
  // Skip keys fractional-indexing can't extend (e.g. hand-written "zzzz"), so one bad row can't block new pages.
  return rows.map((r) => r.position).find(isValidKey) ?? null;
}

function isValidKey(k: string) {
  try {
    generateKeyBetween(k, null);
    return true;
  } catch {
    return false;
  }
}
