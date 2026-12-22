/*
 * 7.3 Meeting context (build plan section 4): where a meeting lives (teamspace, page or row, client page, calendar
 * event, personal), who the context lets in, and moving a meeting to another context. Access itself is evaluated in
 * core.ts (meetingAccess, visibleSql); this file validates a context, picks its default access and reports who
 * gains or loses access on a move. No "server-only": the collab process and tests load it.
 */
import { and, eq, inArray, isNull, sql, or, ne } from "drizzle-orm";
import { z } from "zod";
import { defaultContextAccess } from "../../lib/meetings/access";
import { db, schema } from "../db";
import { rehome } from "../page-tree";
import type { ContextAccess, MeetingContextType } from "../db/schema";
import { MeetingError, meetingAudit, pageLevel, requireMeeting, type User } from "./core";

const { meetings, meetingAttendees, pages, pageShares, teamMembers, teamspaceMembers, teamspaces, users } = schema;

export const contextSchema = z.union([
  z.object({ type: z.literal("personal") }),
  z.object({ type: z.enum(["teamspace", "page", "client", "calendar_event"]), id: z.uuid() }),
]);
export type ContextInput = z.infer<typeof contextSchema>;
export const accessSchema = z.enum(["follow", "invitees_only"]);

/** The columns a context writes on `meetings` (plus pages.teamspace_id, set only while the context lets members in). */
export type ResolvedContext = {
  contextType: MeetingContextType;
  contextId: string | null;
  contextAccess: ContextAccess;
  teamspaceId: string | null;
  linkedPageId: string | null;
  pageTeamspaceId: string | null;
};
const PERSONAL: ResolvedContext = { contextType: "personal", contextId: null, contextAccess: "invitees_only", teamspaceId: null, linkedPageId: null, pageTeamspaceId: null };

/** True when the page or an ancestor is shared with a guest account (a client): the default for such a page is "invitees only". */
export async function pageSharedWithGuest(pageId: string): Promise<boolean> {
  const [r] = await db.execute<{ hit: boolean }>(sql`
    with recursive up as (select id, parent_id, 0 as depth from pages where id = ${pageId}
      union all select p.id, p.parent_id, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100)
    select exists (select 1 from page_shares s join users u on u.id = s.user_id where u.role = 'guest' and s.page_id in (select id from up)) as hit`);
  return Boolean(r?.hit);
}

/**
 * Checks the person may put a meeting in this context and returns what to store. Teamspace: they must be an owner or
 * member of it. Page, row or client: they must be able to open the page. A restricted page (salary tables) never lets
 * anyone follow. `access` overrides the default.
 */
export async function resolveContext(user: User, raw: ContextInput | null | undefined, access?: ContextAccess): Promise<ResolvedContext> {
  const ctx = raw ? contextSchema.parse(raw) : null;
  if (!ctx || ctx.type === "personal") return PERSONAL;
  if (ctx.type === "teamspace") {
    const [m] = await db
      .select({ role: teamspaceMembers.role })
      .from(teamspaceMembers)
      .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
      .where(and(eq(teamspaceMembers.teamspaceId, ctx.id), eq(teamspaceMembers.userId, user.id), eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt)));
    if (user.role === "guest" || !m || (m.role !== "owner" && m.role !== "member")) throw new MeetingError("VALIDATION", "Pick a teamspace where you can add pages.");
    const a = access ?? defaultContextAccess({ type: "teamspace" });
    return { contextType: "teamspace", contextId: ctx.id, contextAccess: a, teamspaceId: ctx.id, linkedPageId: null, pageTeamspaceId: a === "follow" ? ctx.id : null };
  }
  // 7.4's calendar tables don't exist yet, so an event id can't be checked: refuse rather than store one that points nowhere.
  if (ctx.type === "calendar_event") throw new MeetingError("VALIDATION", "Calendar events can't be a meeting's place yet. Pick a teamspace or a page.");
  const p = await pageLevel(user, ctx.id);
  if (!p?.level || p.deleted || p.kind === "meeting") throw new MeetingError("VALIDATION", "Pick a page you can open.");
  const a: ContextAccess = p.restricted ? "invitees_only" : (access ?? defaultContextAccess({ type: ctx.type, sharedWithGuest: await pageSharedWithGuest(ctx.id), restricted: p.restricted }));
  return { contextType: ctx.type, contextId: ctx.id, contextAccess: a, teamspaceId: null, linkedPageId: ctx.id, pageTeamspaceId: null };
}

type Where = Pick<ResolvedContext, "contextType" | "contextId" | "contextAccess" | "teamspaceId">;

/** Active non-guest people a context lets in on its own (empty unless "follow"). ponytail: one pageLevel per user for page contexts; fine for a firm-sized workspace. */
async function audience(workspaceId: string, c: Where): Promise<Set<string>> {
  if (c.contextAccess !== "follow") return new Set();
  if (c.contextType === "teamspace" && c.teamspaceId) {
    const rows = await db
      .select({ id: users.id })
      .from(teamspaceMembers)
      .innerJoin(users, eq(users.id, teamspaceMembers.userId))
      .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
      .where(and(eq(teamspaceMembers.teamspaceId, c.teamspaceId), inArray(teamspaceMembers.role, ["owner", "member", "viewer"]), eq(users.active, true), sql`${users.role} <> 'guest'`, isNull(teamspaces.archivedAt)));
    return new Set(rows.map((r) => r.id));
  }
  if ((c.contextType === "page" || c.contextType === "client") && c.contextId) {
    const all = await db.select().from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true), sql`${users.role} <> 'guest'`));
    const ok = await Promise.all(all.map(async (u) => {
      const p = await pageLevel(u, c.contextId!);
      return p?.level && !p.deleted ? u.id : null;
    }));
    return new Set(ok.filter((x): x is string => Boolean(x)));
  }
  return new Set();
}

/** People who keep access whatever the context says: the owner, attendees with accounts, and explicit share recipients. */
async function alwaysHave(meetingId: string, ownerId: string): Promise<Set<string>> {
  const [att, shares] = await Promise.all([
    db.select({ id: meetingAttendees.userId }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId)),
    db.select({ userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, teamId: pageShares.teamId }).from(pageShares).where(eq(pageShares.pageId, meetingId)),
  ]);
  const set = new Set<string>([ownerId, ...att.flatMap((a) => (a.id ? [a.id] : [])), ...shares.flatMap((s) => (s.userId ? [s.userId] : []))]);
  const tsIds = shares.flatMap((s) => (s.teamspaceId ? [s.teamspaceId] : []));
  if (tsIds.length) for (const r of await db.select({ id: teamspaceMembers.userId }).from(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds))) set.add(r.id);
  const teamIds = shares.flatMap((s) => (s.teamId ? [s.teamId] : [])); // a share to a team (group) reaches its members too
  if (teamIds.length) for (const r of await db.select({ id: teamMembers.userId }).from(teamMembers).innerJoin(schema.teams, eq(schema.teams.id, teamMembers.teamId)).innerJoin(schema.users, eq(schema.users.id, teamMembers.userId)).where(and(inArray(teamMembers.teamId, teamIds), or(eq(schema.teams.kind, "clients"), ne(schema.users.role, "guest"))))) set.add(r.id);
  return set;
}

const moveSchema = z.object({ context: contextSchema, access: accessSchema.optional() });

async function diff(user: User, meetingId: string, raw: unknown) {
  const a = await requireMeeting(user, meetingId, "full");
  const input = moveSchema.parse(raw);
  const target = await resolveContext(user, input.context, input.access);
  const m = a.meeting;
  const [before, after, keep] = await Promise.all([audience(m.workspaceId, m), audience(m.workspaceId, target), alwaysHave(meetingId, m.ownerUserId)]);
  const ids = [...new Set([...before, ...after])].filter((id) => !keep.has(id));
  const names = new Map((ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : []).map((u) => [u.id, u.name]));
  const pick = (from: Set<string>, not: Set<string>) => [...from].filter((id) => !not.has(id) && !keep.has(id)).map((id) => ({ id, name: names.get(id) ?? "" }));
  return { a, target, gain: pick(after, before), lose: pick(before, after) };
}

/** What a move would change, for the confirm dialog: who gains and who loses access. Owner only. */
export async function previewMoveContext(user: User, meetingId: string, raw: unknown) {
  const { gain, lose } = await diff(user, meetingId, raw);
  return { gain, lose };
}

/**
 * Moves a meeting to another context (plan 4.4), owner only. One transaction: context columns, linked page, the page's
 * teamspace and an audit entry. Attendees and explicit shares stay; moving to personal switches access to invitees only.
 */
export async function moveMeetingContext(user: User, meetingId: string, raw: unknown) {
  const { a, target, gain, lose } = await diff(user, meetingId, raw);
  const m = a.meeting;
  await db.transaction(async (tx) => {
    await rehome(tx, { workspaceId: user.workspaceId, pageId: meetingId, home: { teamspaceId: target.pageTeamspaceId } });
    await tx.update(meetings).set({ contextType: target.contextType, contextId: target.contextId, contextAccess: target.contextAccess, teamspaceId: target.teamspaceId, linkedPageId: target.linkedPageId, updatedAt: new Date() }).where(eq(meetings.id, meetingId));
    await meetingAudit(tx, user, meetingId, "context_changed", {
      from: { type: m.contextType, id: m.contextId, access: m.contextAccess },
      to: { type: target.contextType, id: target.contextId, access: target.contextAccess },
      gained: gain.length,
      lost: lose.length,
    });
  });
  return { gain, lose };
}
