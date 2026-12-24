/*
 * 7.3 Meetings: access, settings, storage paths, jobs and inbox alerts shared by the Next app, the collab
 * process (server/meetings-worker.ts, server/realtime.ts) and the db tests. No "server-only": tsx loads it too.
 *
 * Access (docs/meetings.md): a meeting is a page of kind "meeting" in its owner's My pages. The owner has full,
 * an attendee with an account edit, a page share (to the person, a teamspace or a team they're in) up to edit, with
 * meeting_share_scopes limiting what the share shows. Org admins get nothing automatically (they can take over).
 */
import { refusalDigest } from "../../lib/refusal";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { mkdir } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { atLeast, maxLevel, type Level } from "../../lib/access";
import { capLevel, contextGrant, bodyShown, meetingLevel, meetingReveal, meetingScope, revealOf, scopeOf, type Reveal, type Scope } from "../../lib/meetings/access";
import { readSecurity } from "../../lib/org-security";
import { readMeetingSettings } from "../../lib/meetings/settings";
import { accessNow } from "../access-sql";
import { db, schema } from "../db";
import { translator } from "../../i18n/translator";
import { localesFor, perLanguage } from "../recipient-words";

const { meetings, meetingAttendees, meetingShareScopes, pages, pageShares, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces, meetingJobs, notifications } = schema;
export type User = typeof users.$inferSelect;
export type Meeting = typeof meetings.$inferSelect;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Q = typeof db | Tx;

export class MeetingError extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
  constructor(
    public code: "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "CONFLICT" | "LIMIT",
    message: string,
  ) {
    super(message);
  }
}
export const NOT_FOUND = "This meeting doesn't exist or you can't open it.";
const NEED: Record<Level, string> = {
  view: NOT_FOUND,
  comment: NOT_FOUND,
  edit: "Only the meeting's owner and attendees can change this.",
  full: "Only the meeting's owner can do this.",
};

export async function teamspaceIdsOf(userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: teamspaces.id })
    .from(teamspaceMembers)
    .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
    .where(and(eq(teamspaceMembers.userId, userId), isNull(teamspaces.archivedAt)));
  return rows.map((r) => r.id);
}

/**
 * The organisation teams (groups) whose shares reach the person while they are listed. A guest is reached only through
 * a clients group (7.6): a team share to a members group gives them nothing.
 */
export async function teamIdsOf(userId: string): Promise<string[]> {
  const rows = await db
    .select({ id: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .where(and(eq(teamMembers.userId, userId), or(eq(teams.kind, "clients"), ne(users.role, "guest"))));
  return rows.map((r) => r.id);
}

/** Which page_shares rows are the person's: their own, their teamspaces' and their teams' (guests: own and clients groups only). */
function holdsShare(userId: string, guest: boolean, tsIds: string[], teamIds: string[]) {
  const via = [!guest && tsIds.length ? inArray(pageShares.teamspaceId, tsIds) : undefined, teamIds.length ? inArray(pageShares.teamId, teamIds) : undefined];
  return or(eq(pageShares.userId, userId), ...via);
}

/**
 * What the meeting's context grants this person (plan 4.3): null unless context_access is "follow" and they are not a
 * guest. Teamspace: their role in it. Page or client: whether they can open that page (a deleted page grants nothing).
 */
async function contextGrantFor(user: User, m: Meeting) {
  if (user.role === "guest" || m.contextAccess !== "follow") return null;
  let teamspaceRole: (typeof teamspaceMembers.$inferSelect)["role"] | null = null;
  let memberLevel: Level | null = null;
  let pageLvl: Level | null = null;
  if (m.contextType === "teamspace" && m.teamspaceId) {
    const [r] = await db
      .select({ role: teamspaceMembers.role, memberLevel: teamspaces.memberLevel })
      .from(teamspaceMembers)
      .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
      .where(and(eq(teamspaceMembers.teamspaceId, m.teamspaceId), eq(teamspaceMembers.userId, user.id), isNull(teamspaces.archivedAt)));
    teamspaceRole = r?.role ?? null;
    memberLevel = r?.memberLevel ?? null;
  } else if ((m.contextType === "page" || m.contextType === "client") && m.contextId) {
    const [ctx] = await db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, m.contextId));
    const p = ctx?.kind === "meeting" ? null : await pageLevel(user, m.contextId);
    pageLvl = p && !p.deleted ? p.level : null;
  }
  return contextGrant({ type: m.contextType, access: m.contextAccess, guest: false, teamspaceRole, memberLevel, pageLevel: pageLvl });
}

/* One rule for one meeting and for a list of them: the facts are read one meeting or many at a time, and judged here. */

/** The meeting with its page, in the person's workspace. */
const meetingRows = (user: User, ids: string[]) =>
  db
    .select({ meeting: meetings, deletedAt: pages.deletedAt, title: pages.title })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(inArray(meetings.id, ids), eq(meetings.workspaceId, user.workspaceId)));
type MeetingRow = Awaited<ReturnType<typeof meetingRows>>[number];
const attendeeRows = (user: User, ids: string[]) =>
  db.select({ meetingId: meetingAttendees.meetingId, role: meetingAttendees.role }).from(meetingAttendees).where(and(inArray(meetingAttendees.meetingId, ids), eq(meetingAttendees.userId, user.id)));
/** The running shares that reach the person on these meetings, each with what it shows. */
const shareRows = (user: User, ids: string[], tsIds: string[], teamIds: string[]) =>
  db
    .select({ pageId: pageShares.pageId, level: pageShares.level, scope: meetingShareScopes })
    .from(pageShares)
    .leftJoin(meetingShareScopes, eq(meetingShareScopes.shareId, pageShares.id))
    .where(and(inArray(pageShares.pageId, ids), or(isNull(pageShares.expiresAt), sql`${pageShares.expiresAt} > now()`), holdsShare(user.id, user.role === "guest", tsIds, teamIds)));
/** An organisation caps what a guest (client) can be given (7.6 client_max_level). */
const clientMax = async (user: User) => readSecurity((await workspaceMeta(user.workspaceId)).raw).clientMaxLevel;

async function judgeMeeting(
  user: User,
  row: MeetingRow,
  att: { role: string } | undefined,
  shares: Awaited<ReturnType<typeof shareRows>>,
  read: { context: (m: Meeting) => ReturnType<typeof contextGrantFor>; clientMax: () => ReturnType<typeof clientMax> },
) {
  const guest = user.role === "guest";
  // A guest never counts as the owner (7.6): an admin takes such a meeting over.
  const isOwner = !guest && row.meeting.ownerUserId === user.id;
  // A "viewer" attendee reads like a share at view with the member defaults; any other attendee edits.
  const viewerOnly = Boolean(att) && !guest && att!.role === "viewer";
  const isAttendee = Boolean(att) && !guest && !viewerOnly;
  // A share with an end date stops at once when it passes. A guest gets nothing from a share that wasn't made for guests.
  const live: { level: Level; scope: (typeof shares)[number]["scope"] }[] = shares.filter((s) => (!s.scope?.expiresAt || s.scope.expiresAt.getTime() > Date.now()) && (!guest || s.scope?.isGuest));
  if (viewerOnly) live.push({ level: "view", scope: null });
  let shareLevel = live.reduce<Level | null>((l, s) => maxLevel(l, s.level), null);
  if (guest && shareLevel) shareLevel = capLevel(shareLevel, await read.clientMax());
  const ctx = isOwner ? null : await read.context(row.meeting);
  const level = meetingLevel({ isOwner, isAttendee, shareLevel, contextLevel: ctx?.level });
  if (!level) return null;
  const scope = meetingScope({ isOwner, isAttendee, guest, shares: live.map((s) => (s.scope ? scopeOf(s.scope) : null)), context: ctx?.scope })!;
  const reveal = meetingReveal({ isOwner, isAttendee, shares: live.map((s) => (s.scope ? revealOf(s.scope) : null)), context: Boolean(ctx) });
  return { meeting: row.meeting, title: row.title, deletedAt: row.deletedAt, level, scope, reveal, isOwner, isAttendee };
}

/** The person's level and scope on a meeting (live, or in Trash when `trashed`); null when they can't open it. */
export async function meetingAccess(user: User, meetingId: string, opts: { trashed?: boolean } = {}) {
  if (!/^[0-9a-f-]{36}$/.test(meetingId)) return null;
  const [row] = await meetingRows(user, [meetingId]);
  if (!row || (row.deletedAt && !opts.trashed) || !user.active) return null;
  const [att] = await attendeeRows(user, [meetingId]);
  const [tsIds, teamIds] = await Promise.all([teamspaceIdsOf(user.id), teamIdsOf(user.id)]);
  return judgeMeeting(user, row, att, await shareRows(user, [meetingId], tsIds, teamIds), { context: (m) => contextGrantFor(user, m), clientMax: () => clientMax(user) });
}

export type MeetingAccess = NonNullable<Awaited<ReturnType<typeof meetingAccess>>>;

/**
 * meetingAccess for many meetings, read together: the same facts and the same judgement. `around` wraps the look at one
 * meeting's context (closedMeetingPages marks that meeting as being asked about).
 */
export async function meetingAccessMany(user: User, meetingIds: string[], opts: { trashed?: boolean; around?: <T>(meetingId: string, look: () => Promise<T>) => Promise<T> } = {}) {
  const out = new Map<string, MeetingAccess>();
  const ids = [...new Set(meetingIds)].filter((id) => /^[0-9a-f-]{36}$/.test(id));
  if (!ids.length || !user.active) return out;
  const [rows, attending, tsIds, teamIds] = await Promise.all([meetingRows(user, ids), attendeeRows(user, ids), teamspaceIdsOf(user.id), teamIdsOf(user.id)]);
  const att = new Map(attending.map((a) => [a.meetingId, a]));
  const shares = new Map<string, Awaited<ReturnType<typeof shareRows>>>();
  for (const s of await shareRows(user, ids, tsIds, teamIds)) (shares.get(s.pageId) ?? shares.set(s.pageId, []).get(s.pageId)!).push(s);
  let max: ReturnType<typeof clientMax> | undefined;
  // What a teamspace grants is the same for every meeting that follows it; a page is looked at for each.
  const spaces = new Map<string, ReturnType<typeof contextGrantFor>>();
  for (const row of rows) {
    if (row.deletedAt && !opts.trashed) continue;
    const look = (m: Meeting) => {
      if (m.contextType !== "teamspace" || m.contextAccess !== "follow" || !m.teamspaceId) return opts.around ? opts.around(m.id, () => contextGrantFor(user, m)) : contextGrantFor(user, m);
      return spaces.get(m.teamspaceId) ?? spaces.set(m.teamspaceId, contextGrantFor(user, m)).get(m.teamspaceId)!;
    };
    const a = await judgeMeeting(user, row, att.get(row.meeting.id), shares.get(row.meeting.id) ?? [], { context: look, clientMax: () => (max ??= clientMax(user)) });
    if (a) out.set(row.meeting.id, a);
  }
  return out;
}

/** What a meeting's page gives someone who has the meeting. */
const bodyLevel = (a: MeetingAccess, guest: boolean): Level | null => (!bodyShown(a.scope, a.reveal, guest) ? null : guest ? "view" : a.level);
/** A share that names the person on a meeting they don't have (it ended, or shows them nothing) closes its page. */
const namedOn = async (userId: string, ids: string[]) => {
  const [tsIds, teamIds] = await Promise.all([teamspaceIdsOf(userId), teamIdsOf(userId)]);
  return new Set((await db.select({ pageId: pageShares.pageId }).from(pageShares).where(and(inArray(pageShares.pageId, ids), holdsShare(userId, false, tsIds, teamIds)))).map((r) => r.pageId));
};

/**
 * The level of a meeting's page for every reader of the page itself (pageAccess, accessNow, tokens, search, files, API, MCP).
 * A meeting the person has: their level on it, or null when what they were given leaves out what the page holds (bodyShown);
 * a guest reads at most. For a member the readers take the higher of this level and the ordinary page rule's (being named
 * never gives less than the page already gave). Named in a share that gives nothing (it ended): null. A member nobody named: undefined, so the
 * ordinary page rule decides (a parent page, a teamspace, an organisation-wide share or a link), as before. Trashed
 * meetings keep their level, as pages do. Ask it only about pages of kind "meeting": one with no `meetings` row (early data)
 * keeps the ordinary rule for members and stays closed to guests.
 */
export async function meetingPageLevel(userId: string, pageId: string): Promise<Level | null | undefined> {
  if (!/^[0-9a-f-]{36}$/.test(pageId)) return undefined;
  const [m] = await db.select({ id: meetings.id }).from(meetings).where(eq(meetings.id, pageId));
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!m) return user?.role === "guest" ? null : undefined;
  if (!user?.active || user.removedAt) return null;
  const guest = user.role === "guest";
  const a = await meetingAccess(user, pageId, { trashed: true });
  if (a) return bodyLevel(a, guest);
  if (guest) return null;
  return (await namedOn(userId, [pageId])).has(pageId) ? null : undefined;
}

/** meetingPageLevel for many pages at once, for lists. Every id asked has an entry. */
export async function meetingPageLevels(userId: string, pageIds: string[], around?: <T>(meetingId: string, look: () => Promise<T>) => Promise<T>): Promise<Map<string, Level | null | undefined>> {
  const out = new Map<string, Level | null | undefined>(pageIds.map((id) => [id, undefined]));
  const ids = [...out.keys()].filter((id) => /^[0-9a-f-]{36}$/.test(id));
  if (!ids.length) return out;
  const [found, [user]] = await Promise.all([db.select({ id: meetings.id }).from(meetings).where(inArray(meetings.id, ids)), db.select().from(users).where(eq(users.id, userId))]);
  const real = found.map((m) => m.id);
  const isReal = new Set(real);
  if (user?.role === "guest") for (const id of ids) if (!isReal.has(id)) out.set(id, null);
  if (!real.length) return out;
  if (!user?.active || user.removedAt) {
    for (const id of real) out.set(id, null);
    return out;
  }
  const guest = user.role === "guest";
  const access = await meetingAccessMany(user, real, { trashed: true, around });
  const rest = real.filter((id) => !access.has(id));
  const named = !guest && rest.length ? await namedOn(userId, rest) : new Set<string>();
  for (const id of real) {
    const a = access.get(id);
    out.set(id, a ? bodyLevel(a, guest) : guest || named.has(id) ? null : undefined);
  }
  return out;
}

const asking = new AsyncLocalStorage<ReadonlySet<string>>();

/**
 * Which of these pages are meeting pages whose shares don't count for this person (meetingPageLevel says null): a subpage
 * inherits nothing from a share the meeting page itself ignores. A meeting filed under its own subpage can't loop here.
 */
export async function closedMeetingPages(userId: string, pageIds: string[]): Promise<Set<string>> {
  if (!pageIds.length) return new Set();
  const rows = await db.select({ id: meetings.id }).from(meetings).where(inArray(meetings.id, [...new Set(pageIds)]));
  const seen = asking.getStore() ?? new Set<string>();
  const closed = new Set(rows.filter((r) => seen.has(r.id)).map((r) => r.id));
  const ask = rows.filter((r) => !seen.has(r.id)).map((r) => r.id);
  const levels = await meetingPageLevels(userId, ask, (id, look) => asking.run(new Set([...seen, id]), look));
  for (const id of ask) if (levels.get(id) === null) closed.add(id);
  return closed;
}

/** Loads a meeting the person may open and checks their level; a missing part of the scope is NOT_FOUND (spec: don't reveal it). */
export async function requireMeeting(user: User, meetingId: string, need: Level = "edit", part?: keyof Scope, opts: { trashed?: boolean } = {}): Promise<MeetingAccess> {
  const a = await meetingAccess(user, meetingId, opts);
  if (!a) throw new MeetingError("NOT_FOUND", NOT_FOUND);
  if (part && !a.scope[part]) throw new MeetingError("NOT_FOUND", NOT_FOUND);
  if (!atLeast(a.level, need)) throw new MeetingError("FORBIDDEN", NEED[need]);
  return a;
}

/** What the SQL visibility rule needs: the person's teamspaces, those where a context grant applies, and the pages whose meetings they may follow. */
export type Visibility = { tsIds: string[]; teamIds: string[]; ctxTsIds: string[]; pageIds: string[] };

/**
 * Resolves the person's context grants once per request. Page contexts are checked with pageLevel for each distinct
 * page that has a "follow" meeting (ponytail: one lookup per such page; cache or batch if a firm has thousands).
 */
export async function visibilityOf(user: User): Promise<Visibility> {
  const [tsIds, teamIds] = await Promise.all([teamspaceIdsOf(user.id), teamIdsOf(user.id)]);
  if (user.role === "guest") return { tsIds, teamIds, ctxTsIds: [], pageIds: [] };
  const roles = await db
    .select({ id: teamspaceMembers.teamspaceId })
    .from(teamspaceMembers)
    .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
    .where(and(eq(teamspaceMembers.userId, user.id), isNull(teamspaces.archivedAt), inArray(teamspaceMembers.role, ["owner", "member", "viewer"])));
  const ctxPages = await db.execute<{ id: string }>(sql`select distinct context_id as id from meetings where workspace_id = ${user.workspaceId} and context_access = 'follow' and context_type in ('page', 'client') and not exists (select 1 from meetings x where x.id = meetings.context_id)`);
  const checked = await Promise.all([...ctxPages].map(async (r) => {
    const p = await pageLevel(user, r.id);
    return p?.level && !p.deleted ? r.id : null;
  }));
  return { tsIds, teamIds, ctxTsIds: roles.map((r) => r.id), pageIds: checked.filter((x): x is string => Boolean(x)) };
}

const uuidList = (ids: string[]) => sql.join(ids.map((t) => sql`${t}::uuid`), sql`, `);

/** SQL tail for a page_shares row aliased s: " or s.teamspace_id in (...) or s.team_id in (...)" for the person's teamspaces (never for guests) and teams (see teamIdsOf). */
export function shareHolderSql(user: User, v: Visibility) {
  return sql`${user.role !== "guest" && v.tsIds.length ? sql`or s.teamspace_id in (${uuidList(v.tsIds)})` : sql``} ${v.teamIds.length ? sql`or s.team_id in (${uuidList(v.teamIds)})` : sql``}`;
}

/** SQL tail for a share's meeting_share_scopes row aliased sc: a guest counts only a row made for guests. */
export const guestRowSql = (user: User) => (user.role === "guest" ? sql`and sc.is_guest` : sql``);

/**
 * SQL condition on `meetings` (aliased m, joined to its page p): meetings the person can open. Same rule as
 * meetingAccess, so the list, search, counts and the project block never disagree (filterVisibleMeetings).
 */
export function visibleSql(user: User, v: Visibility) {
  const ts = shareHolderSql(user, v);
  const follow = [
    v.ctxTsIds.length ? sql`(m.context_type = 'teamspace' and m.teamspace_id in (${uuidList(v.ctxTsIds)}))` : null,
    v.pageIds.length ? sql`(m.context_type in ('page', 'client') and m.context_id in (${uuidList(v.pageIds)}))` : null,
  ].filter((x) => x !== null);
  return sql`(${user.role === "guest" ? sql`false` : sql`m.owner_user_id = ${user.id}`}
    ${user.role === "guest" ? sql`` : sql`or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id})`}
    ${follow.length ? sql`or (m.context_access = 'follow' and (${sql.join(follow, sql` or `)}))` : sql``}
    or exists (select 1 from page_shares s left join meeting_share_scopes sc on sc.share_id = s.id where s.page_id = m.id and (s.user_id = ${user.id} ${ts}) and (sc.expires_at is null or sc.expires_at > now()) and (s.expires_at is null or s.expires_at > now()) ${guestRowSql(user)}))`;
}

/** The ids among `ids` the person can open (live meetings in their workspace). */
export async function filterVisibleMeetings(user: User, ids: string[]): Promise<string[]> {
  if (!ids.length || !user.active) return [];
  const v = await visibilityOf(user);
  const rows = await db.execute<{ id: string }>(sql`
    select m.id from meetings m join pages p on p.id = m.id
    where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and m.id in (${uuidList(ids)}) and ${visibleSql(user, v)}`);
  return [...rows].map((r) => r.id);
}

/**
 * The person's level on an ordinary page (the "Project or client" link, Send to tasks' table), from the one rule
 * in src/server/access-sql.ts (src/server/pages.ts is server-only and this also loads in the collab process and
 * tests). Also says whether the page or an ancestor is restricted (salary tables), so its title is never sent to Claude.
 */
export async function pageLevel(user: User, pageId: string): Promise<{ level: Level | null; restricted: boolean; title: string; deleted: boolean; kind: string; teamspaceId: string | null; ownerId: string | null; workspaceId: string } | null> {
  const [page] = await db.select().from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, user.workspaceId)));
  if (!page) return null;
  const [{ restricted }] = await db.execute<{ restricted: boolean }>(sql`
    with recursive up as (
      select parent_id, access_restricted, 0 as depth from pages where id = ${pageId}
      union all
      select p.parent_id, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select bool_or(access_restricted) as restricted from up`);
  const { level } = await accessNow(db.$client, user.id, pageId);
  return { level, restricted, title: page.title, deleted: Boolean(page.deletedAt), kind: page.kind, teamspaceId: page.teamspaceId, ownerId: page.ownerId, workspaceId: page.workspaceId };
}

/* Settings ------------------------------------------------------------------------------------------------- */

/** An organisation that is being deleted gets no Notetaker, and nothing more is written down for it. A cancelled deletion brings it back. */
export const orgStaying = sql<boolean>`exists (select 1 from workspaces w where w.id = meetings.workspace_id and w.deleted_at is null)`;

export async function workspaceMeta(workspaceId: string, q: Q = db) {
  const [ws] = await q.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const raw = (ws?.settings ?? {}) as Record<string, unknown>;
  const tz = typeof raw["workspace.timezone"] === "string" ? (raw["workspace.timezone"] as string) : "Asia/Kolkata";
  return { settings: readMeetingSettings(raw), timeZone: tz, raw };
}

/* Storage: data/meetings/ws/{workspace_id}/{recording_id}/… (MEETINGS_DATA_DIR overrides data/meetings) ------- */

export const dataRoot = () => path.resolve(process.env.MEETINGS_DATA_DIR ?? path.join(process.cwd(), "data", "meetings"));
export const recordingDir = (workspaceId: string, recordingId: string) => path.join(dataRoot(), "ws", workspaceId, recordingId);
/** Absolute path of a storage key, refusing anything that escapes the data folder. */
export function storagePath(key: string): string {
  const p = path.resolve(dataRoot(), key);
  if (!p.startsWith(dataRoot() + path.sep)) throw new Error("Bad storage key.");
  return p;
}
export const storageKey = (abs: string) => path.relative(dataRoot(), abs);
export async function ensureDir(dir: string) {
  await mkdir(dir, { recursive: true });
  return dir;
}

/* Jobs (server/meetings-worker.ts runs them) ------------------------------------------------------------- */

export type JobKind =
  | "finalize"
  | "repair_gaps"
  | "transcribe_upload"
  | "transcribe_ahead"
  | "summarize"
  | "enhance"
  | "stale_check"
  | "audio_reminders"
  | "remove_audio"
  | "purge"
  | "voice_profile";

/** Queues a job; with a dedupe key, a queued or running job with that key wins (nothing is added). */
export async function enqueue(q: Q, kind: JobKind, payload: Record<string, unknown>, opts: { dedupe?: string; runAt?: Date } = {}) {
  await q
    .insert(meetingJobs)
    .values({ kind, payload, dedupeKey: opts.dedupe ?? null, runAt: opts.runAt ?? new Date() })
    .onConflictDoNothing({ target: meetingJobs.dedupeKey, where: sql`${meetingJobs.status} in ('queued', 'running')` });
}

/* Inbox alerts: notifications rows of kind "meeting" on the meeting's page ------------------------------- */

/** A sentence in the receiver's words (the "server.meeting" messages). */
export type Say = (t: (key: string, values?: Record<string, string | number>) => string) => string;

export async function notify(q: Q, input: { workspaceId: string; userIds: string[]; actorId: string | null; meetingId: string; sourceId: string; subject: Say; message?: Say | string; invite?: boolean; extra?: { suggestion?: string } }) {
  const ids = [...new Set(input.userIds)].filter((u) => u !== input.actorId);
  if (!ids.length) return;
  const locale = await localesFor(q, ids);
  const words = perLanguage((language) => {
    const t = translator(language, "server.meeting");
    return t;
  });
  const detail = (userId: string) => {
    const t = words(locale(userId).language);
    return { subject: input.subject(t), message: typeof input.message === "function" ? input.message(t) : input.message, ...(input.invite ? { invite: true } : {}), ...(input.extra ?? {}) };
  };
  await q
    .insert(notifications)
    .values(ids.map((userId) => ({ workspaceId: input.workspaceId, userId, actorId: input.actorId, pageId: input.meetingId, kind: "meeting" as const, sourceId: input.sourceId, detail: detail(userId) })))
    .onConflictDoNothing();
}

/** Active owners and admins of a workspace. */
export const adminIds = async (workspaceId: string) =>
  (await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true), inArray(users.role, ["owner", "admin"])))).map((r) => r.id);

/** One audit_log row about a meeting (action "meeting.*"); pass the transaction to write it inside one. */
export const meetingAudit = (q: Q, user: Pick<User, "id" | "workspaceId">, meetingId: string, action: string, detail: Record<string, unknown> = {}) =>
  q.insert(schema.auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: meetingId, action: `meeting.${action}`, detail });
