/*
 * 7.3 Meetings: access, settings, storage paths, jobs and inbox alerts shared by the Next app, the collab
 * process (server/meetings-worker.ts, server/realtime.ts) and the db tests. No "server-only": tsx loads it too.
 *
 * Access (docs/meetings.md): a meeting is a page of kind "meeting" in its owner's My pages. The owner has full,
 * an attendee with an account edit, a page share (to the person, a teamspace or a team they're in) up to edit, with
 * meeting_share_scopes limiting what the share shows. Org admins get nothing automatically (they can take over).
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { atLeast, effectiveAccess, maxLevel, roleLevel, type ChainNode, type Level } from "../../lib/access";
import { capLevel, contextGrant, meetingLevel, meetingReveal, meetingScope, revealOf, scopeOf, type Reveal, type Scope } from "../../lib/meetings/access";
import { readSecurity } from "../../lib/org-security";
import { readMeetingSettings } from "../../lib/meetings/settings";
import { db, schema } from "../db";
import { translator } from "../../i18n/translator";
import { localesFor, perLanguage } from "../recipient-words";

const { meetings, meetingAttendees, meetingShareScopes, pages, pageShares, teamMembers, teamspaceMembers, teamspaces, users, workspaces, meetingJobs, notifications } = schema;
export type User = typeof users.$inferSelect;
export type Meeting = typeof meetings.$inferSelect;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Q = typeof db | Tx;

export class MeetingError extends Error {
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

/** The organisation teams (groups) the person is in: a share to a team reaches them while they are listed. */
export async function teamIdsOf(userId: string): Promise<string[]> {
  const rows = await db.select({ id: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, userId));
  return rows.map((r) => r.id);
}

/** Which page_shares rows are the person's: their own, their teamspaces' and their teams' (guests only get shares made to them). */
function holdsShare(userId: string, guest: boolean, tsIds: string[], teamIds: string[]) {
  const via = guest ? [] : [tsIds.length ? inArray(pageShares.teamspaceId, tsIds) : undefined, teamIds.length ? inArray(pageShares.teamId, teamIds) : undefined];
  return or(eq(pageShares.userId, userId), ...via);
}

/**
 * What the meeting's context grants this person (plan 4.3): null unless context_access is "follow" and they are not a
 * guest. Teamspace: their role in it. Page or client: whether they can open that page (a deleted page grants nothing).
 */
async function contextGrantFor(user: User, m: Meeting) {
  if (user.role === "guest" || m.contextAccess !== "follow") return null;
  let teamspaceRole: (typeof teamspaceMembers.$inferSelect)["role"] | null = null;
  let pageLvl: Level | null = null;
  if (m.contextType === "teamspace" && m.teamspaceId) {
    const [r] = await db
      .select({ role: teamspaceMembers.role })
      .from(teamspaceMembers)
      .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
      .where(and(eq(teamspaceMembers.teamspaceId, m.teamspaceId), eq(teamspaceMembers.userId, user.id), isNull(teamspaces.archivedAt)));
    teamspaceRole = r?.role ?? null;
  } else if ((m.contextType === "page" || m.contextType === "client") && m.contextId) {
    const p = await pageLevel(user, m.contextId);
    pageLvl = p && !p.deleted ? p.level : null;
  }
  return contextGrant({ type: m.contextType, access: m.contextAccess, guest: false, teamspaceRole, pageLevel: pageLvl });
}

/** The person's level and scope on a meeting (live, or in Trash when `trashed`); null when they can't open it. */
export async function meetingAccess(user: User, meetingId: string, opts: { trashed?: boolean } = {}) {
  if (!/^[0-9a-f-]{36}$/.test(meetingId)) return null;
  const [row] = await db
    .select({ meeting: meetings, deletedAt: pages.deletedAt, title: pages.title })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(eq(meetings.id, meetingId), eq(meetings.workspaceId, user.workspaceId)));
  if (!row || (row.deletedAt && !opts.trashed) || !user.active) return null;
  const isOwner = row.meeting.ownerUserId === user.id;
  const [att] = await db.select({ id: meetingAttendees.id, role: meetingAttendees.role }).from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, meetingId), eq(meetingAttendees.userId, user.id)));
  const guest = user.role === "guest";
  // A "viewer" attendee reads like a share at view with the member defaults; any other attendee edits.
  const viewerOnly = Boolean(att) && !guest && att.role === "viewer";
  const isAttendee = Boolean(att) && !guest && !viewerOnly;
  const [tsIds, teamIds] = await Promise.all([teamspaceIdsOf(user.id), teamIdsOf(user.id)]);
  const shares = await db
    .select({ level: pageShares.level, scope: meetingShareScopes })
    .from(pageShares)
    .leftJoin(meetingShareScopes, eq(meetingShareScopes.shareId, pageShares.id))
    .where(and(eq(pageShares.pageId, meetingId), or(isNull(pageShares.expiresAt), sql`${pageShares.expiresAt} > now()`), holdsShare(user.id, guest, tsIds, teamIds)));
  // A share with an end date stops at once when it passes.
  const live = shares.filter((s) => !s.scope?.expiresAt || s.scope.expiresAt.getTime() > Date.now());
  if (viewerOnly) live.push({ level: "view", scope: null });
  let shareLevel = live.reduce<Level | null>((l, s) => maxLevel(l, s.level), null);
  // An organisation caps what a guest (client) can be given (7.6 client_max_level).
  if (guest && shareLevel) shareLevel = capLevel(shareLevel, readSecurity((await workspaceMeta(user.workspaceId)).raw).clientMaxLevel);
  const ctx = isOwner ? null : await contextGrantFor(user, row.meeting);
  const level = meetingLevel({ isOwner, isAttendee, shareLevel, contextLevel: ctx?.level });
  if (!level) return null;
  const scope = meetingScope({ isOwner, isAttendee, guest, shares: live.map((s) => (s.scope ? scopeOf(s.scope) : null)), context: ctx?.scope })!;
  const reveal = meetingReveal({ isOwner, isAttendee, shares: live.map((s) => (s.scope ? revealOf(s.scope) : null)), context: Boolean(ctx) });
  return { meeting: row.meeting, title: row.title, deletedAt: row.deletedAt, level, scope, reveal, isOwner, isAttendee };
}
export type { Reveal };
export type MeetingAccess = NonNullable<Awaited<ReturnType<typeof meetingAccess>>>;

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
  const ctxPages = await db.execute<{ id: string }>(sql`select distinct context_id as id from meetings where workspace_id = ${user.workspaceId} and context_access = 'follow' and context_type in ('page', 'client')`);
  const checked = await Promise.all([...ctxPages].map(async (r) => {
    const p = await pageLevel(user, r.id);
    return p?.level && !p.deleted ? r.id : null;
  }));
  return { tsIds, teamIds, ctxTsIds: roles.map((r) => r.id), pageIds: checked.filter((x): x is string => Boolean(x)) };
}

const uuidList = (ids: string[]) => sql.join(ids.map((t) => sql`${t}::uuid`), sql`, `);

/** SQL tail for a page_shares row aliased s: " or s.teamspace_id in (...) or s.team_id in (...)" for the person's teamspaces and teams (never for guests). */
export function shareHolderSql(user: User, v: Visibility) {
  if (user.role === "guest") return sql``;
  return sql`${v.tsIds.length ? sql`or s.teamspace_id in (${uuidList(v.tsIds)})` : sql``} ${v.teamIds.length ? sql`or s.team_id in (${uuidList(v.teamIds)})` : sql``}`;
}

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
  return sql`(m.owner_user_id = ${user.id}
    ${user.role === "guest" ? sql`` : sql`or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id})`}
    ${follow.length ? sql`or (m.context_access = 'follow' and (${sql.join(follow, sql` or `)}))` : sql``}
    or exists (select 1 from page_shares s left join meeting_share_scopes sc on sc.share_id = s.id where s.page_id = m.id and (s.user_id = ${user.id} ${ts}) and (sc.expires_at is null or sc.expires_at > now()) and (s.expires_at is null or s.expires_at > now())))`;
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
 * The person's level on an ordinary page (the "Project or client" link, Send to tasks' table). Same rules as
 * src/server/pages.ts pageAccess, repeated here because that module is server-only (Next) and this one also
 * loads in the collab process and tests. Also says whether the page or an ancestor is restricted (salary tables),
 * so its title is never sent to Claude.
 */
export async function pageLevel(user: User, pageId: string): Promise<{ level: Level | null; restricted: boolean; title: string; deleted: boolean; kind: string; teamspaceId: string | null; ownerId: string | null; workspaceId: string } | null> {
  const [page] = await db.select().from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, user.workspaceId)));
  if (!page) return null;
  const chain = [
    ...(await db.execute<{ id: string; parent_id: string | null; kind: string; access_restricted: boolean }>(sql`
    with recursive up as (
      select id, parent_id, kind, access_restricted, 0 as depth from pages where id = ${pageId}
      union all
      select p.id, p.parent_id, p.kind, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select id, parent_id, kind, access_restricted from up order by depth`)),
  ];
  const tsIds = await teamspaceIdsOf(user.id);
  const [role] = page.teamspaceId && tsIds.includes(page.teamspaceId) ? await db.select({ role: teamspaceMembers.role }).from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, page.teamspaceId), eq(teamspaceMembers.userId, user.id))) : [];
  const shares = await db
    .select({ pageId: pageShares.pageId, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, level: pageShares.level })
    .from(pageShares)
    .where(and(or(isNull(pageShares.expiresAt), sql`${pageShares.expiresAt} > now()`), inArray(pageShares.pageId, chain.map((c) => c.id)), tsIds.length ? or(eq(pageShares.userId, user.id), inArray(pageShares.teamspaceId, tsIds)) : eq(pageShares.userId, user.id)));
  const nodes: ChainNode[] = chain.map((c, i) => ({
    id: c.id,
    restricted: c.access_restricted,
    isRow: chain[i + 1]?.kind === "database",
    shares: shares.filter((s) => s.pageId === c.id).map((s) => ({ principal: s.userId ? `user:${s.userId}` : `ts:${s.teamspaceId}`, level: s.level })),
  }));
  const own = !page.teamspaceId && page.ownerId === user.id;
  const { level } = effectiveAccess({ chain: nodes, base: own ? "full" : roleLevel(role?.role), keepsBase: own || role?.role === "owner" });
  return { level, restricted: chain.some((c) => c.access_restricted), title: page.title, deleted: Boolean(page.deletedAt), kind: page.kind, teamspaceId: page.teamspaceId, ownerId: page.ownerId, workspaceId: page.workspaceId };
}

/* Settings ------------------------------------------------------------------------------------------------- */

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
