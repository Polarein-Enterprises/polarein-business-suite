/*
 * 7.3 Meetings: access, settings, storage paths, jobs and inbox alerts shared by the Next app, the collab
 * process (server/meetings-worker.ts, server/realtime.ts) and the db tests. No "server-only": tsx loads it too.
 *
 * Access (docs/meetings.md): a meeting is a page of kind "meeting" in its owner's My pages. The owner has full,
 * an attendee with an account edit, a page share (to the person or a teamspace they're in) up to edit, with
 * meeting_share_scopes limiting what the share shows. Org admins get nothing automatically (they can take over).
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { atLeast, effectiveAccess, maxLevel, roleLevel, type ChainNode, type Level } from "../../lib/access";
import { meetingLevel, meetingScope, scopeOf, type Scope } from "../../lib/meetings/access";
import { readMeetingSettings } from "../../lib/meetings/settings";
import { db, schema } from "../db";

const { meetings, meetingAttendees, meetingShareScopes, pages, pageShares, teamspaceMembers, teamspaces, users, workspaces, meetingJobs, notifications } = schema;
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
  const [att] = await db.select({ id: meetingAttendees.id }).from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, meetingId), eq(meetingAttendees.userId, user.id)));
  const isAttendee = Boolean(att) && user.role !== "guest";
  const tsIds = await teamspaceIdsOf(user.id);
  const shares = await db
    .select({ level: pageShares.level, scope: meetingShareScopes })
    .from(pageShares)
    .leftJoin(meetingShareScopes, eq(meetingShareScopes.shareId, pageShares.id))
    .where(and(eq(pageShares.pageId, meetingId), tsIds.length ? or(eq(pageShares.userId, user.id), inArray(pageShares.teamspaceId, tsIds)) : eq(pageShares.userId, user.id)));
  const shareLevel = shares.reduce<Level | null>((l, s) => maxLevel(l, s.level), null);
  const level = meetingLevel({ isOwner, isAttendee, shareLevel });
  if (!level) return null;
  const scope = meetingScope({ isOwner, isAttendee, guest: user.role === "guest", shares: shares.map((s) => (s.scope ? scopeOf(s.scope) : null)) })!;
  return { meeting: row.meeting, title: row.title, deletedAt: row.deletedAt, level, scope, isOwner, isAttendee };
}
export type MeetingAccess = NonNullable<Awaited<ReturnType<typeof meetingAccess>>>;

/** Loads a meeting the person may open and checks their level; a missing part of the scope is NOT_FOUND (spec: don't reveal it). */
export async function requireMeeting(user: User, meetingId: string, need: Level = "edit", part?: keyof Scope, opts: { trashed?: boolean } = {}): Promise<MeetingAccess> {
  const a = await meetingAccess(user, meetingId, opts);
  if (!a) throw new MeetingError("NOT_FOUND", NOT_FOUND);
  if (part && !a.scope[part]) throw new MeetingError("NOT_FOUND", NOT_FOUND);
  if (!atLeast(a.level, need)) throw new MeetingError("FORBIDDEN", NEED[need]);
  return a;
}

/**
 * SQL condition on `meetings` (aliased m, joined to its page p): meetings the person can open. Same rule as
 * meetingAccess, so the list, search, counts and the project block never disagree (filterVisibleMeetings).
 */
export function visibleSql(user: User, tsIds: string[]) {
  const ts = tsIds.length ? sql`or s.teamspace_id in (${sql.join(tsIds.map((t) => sql`${t}::uuid`), sql`, `)})` : sql``;
  return sql`(m.owner_user_id = ${user.id}
    ${user.role === "guest" ? sql`` : sql`or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id})`}
    or exists (select 1 from page_shares s where s.page_id = m.id and (s.user_id = ${user.id} ${ts})))`;
}

/** The ids among `ids` the person can open (live meetings in their workspace). */
export async function filterVisibleMeetings(user: User, ids: string[]): Promise<string[]> {
  if (!ids.length || !user.active) return [];
  const tsIds = await teamspaceIdsOf(user.id);
  const rows = await db.execute<{ id: string }>(sql`
    select m.id from meetings m join pages p on p.id = m.id
    where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and m.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) and ${visibleSql(user, tsIds)}`);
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
    .where(and(inArray(pageShares.pageId, chain.map((c) => c.id)), tsIds.length ? or(eq(pageShares.userId, user.id), inArray(pageShares.teamspaceId, tsIds)) : eq(pageShares.userId, user.id)));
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
  | "voice_embed";

/** Queues a job; with a dedupe key, a queued or running job with that key wins (nothing is added). */
export async function enqueue(q: Q, kind: JobKind, payload: Record<string, unknown>, opts: { dedupe?: string; runAt?: Date } = {}) {
  await q
    .insert(meetingJobs)
    .values({ kind, payload, dedupeKey: opts.dedupe ?? null, runAt: opts.runAt ?? new Date() })
    .onConflictDoNothing({ target: meetingJobs.dedupeKey, where: sql`${meetingJobs.status} in ('queued', 'running')` });
}

/* Inbox alerts: notifications rows of kind "meeting" on the meeting's page ------------------------------- */

export async function notify(q: Q, input: { workspaceId: string; userIds: string[]; actorId: string | null; meetingId: string; sourceId: string; subject: string; message?: string }) {
  const ids = [...new Set(input.userIds)].filter((u) => u !== input.actorId);
  if (!ids.length) return;
  await q
    .insert(notifications)
    .values(ids.map((userId) => ({ workspaceId: input.workspaceId, userId, actorId: input.actorId, pageId: input.meetingId, kind: "meeting" as const, sourceId: input.sourceId, detail: { subject: input.subject, message: input.message } })))
    .onConflictDoNothing();
}

/** Active owners and admins of a workspace. */
export const adminIds = async (workspaceId: string) =>
  (await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true), inArray(users.role, ["owner", "admin"])))).map((r) => r.id);
