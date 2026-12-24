/*
 * 7.3 phase C: the Share dialog's server side. Shares of a meeting are page_shares rows on the meeting's page; what a
 * recipient sees is the meeting_share_scopes row (summary always; action items, notes, transcript, audio, agenda,
 * join link, attendee names). Guests (clients) are held to the organisation's rules: Allow guests, Members can share
 * with guests, and the highest level a client can have. Only the owner shares. In-app notices only; email is a
 * separate step (emailLinkTo in link.ts, emailNotes in notes-mail.ts).
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { rank, type Level } from "../../lib/access";
import { clientParts, type Reveal, type Scope } from "../../lib/meetings/access";
import { canShareWithClients, readSecurity, type Security } from "../../lib/org-security";
import { isEmail, MAX_RECIPIENTS } from "../../lib/send";
import { db, schema } from "../db";
import { MeetingError, meetingAudit, notify, requireMeeting, workspaceMeta, type User } from "./core";
import { CLIENT_SHARE_DEFAULTS, peopleByEmail } from "./people";
import { expiryDay, keepExpiry } from "../../lib/access";

const { meetingAttendees, meetingShareScopes, meetingSummaries, meetingActionItems, pageShares, teamMembers, teams, teamspaces, users } = schema;
const uuid = z.uuid();
const SHARE_LEVELS = ["view", "comment", "edit"] as const;
const MEMBER_SHARE_DEFAULTS = { includeActionItems: true, includeNotes: false, includeTranscript: true, includeAudio: false, includeAgenda: true, includeJoinLink: true, includeAttendees: true } as const;

/** What a share shows beyond the summary, which is always there. */
export const shareScopeInput = z.object({
  action_items: z.boolean(),
  notes: z.boolean(),
  transcript: z.boolean(),
  audio: z.boolean(),
  agenda: z.boolean(),
  join_link: z.boolean(),
  attendees: z.boolean(),
});
export type ShareScope = z.infer<typeof shareScopeInput>;
const toRow = (s: ShareScope) => ({ includeActionItems: s.action_items, includeNotes: s.notes, includeTranscript: s.transcript, includeAudio: s.audio, includeAgenda: s.agenda, includeJoinLink: s.join_link, includeAttendees: s.attendees });
const fromRow = (r: typeof meetingShareScopes.$inferSelect | null, guest: boolean): ShareScope => {
  const d = guest ? CLIENT_SHARE_DEFAULTS : MEMBER_SHARE_DEFAULTS;
  const x = r ?? { ...d };
  return { action_items: x.includeActionItems, notes: x.includeNotes, transcript: x.includeTranscript, audio: x.includeAudio, agenda: x.includeAgenda, join_link: x.includeJoinLink, attendees: x.includeAttendees };
};
export const defaultShareScope = (guest: boolean): ShareScope => fromRow(null, guest);

const limitsOf = (sec: Security, user: User) => ({ allowGuests: sec.allowGuests, canShareWithClients: canShareWithClients(sec, user.role), clientMaxLevel: sec.clientMaxLevel });

export type ShareRow = { shareId: string; kind: "user" | "team" | "teamspace"; id: string; name: string; email: string | null; guest: boolean; /** Made before the person or group counted as guests: they see nothing until it is shared again. */ shareAgain: boolean; members: number | null; level: Level; scope: ShareScope; expiresOn: string | null };

/** People who actually receive a group share: active, not removed, not guests. */
const receives = sql`u.active and u.removed_at is null and u.role <> 'guest'`;
async function memberCounts(workspaceId: string) {
  const rows = await db.execute<{ kind: "team" | "teamspace"; id: string; n: number }>(sql`
    select 'team' as kind, tm.team_id as id, count(*)::int as n from team_members tm join users u on u.id = tm.user_id join teams t on t.id = tm.team_id
      where u.workspace_id = ${workspaceId} and u.active and u.removed_at is null and (t.kind = 'clients' or u.role <> 'guest') group by tm.team_id
    union all
    select 'teamspace', m.teamspace_id, count(*)::int from teamspace_members m join users u on u.id = m.user_id
      where u.workspace_id = ${workspaceId} and ${receives} and m.role <> 'guest' group by m.teamspace_id`);
  const out = { team: new Map<string, number>(), teamspace: new Map<string, number>() };
  for (const r of rows) out[r.kind].set(r.id, r.n);
  return out;
}

/** The groups and teamspaces the Share picker offers, with member counts. Teamspaces: the ones the person is in (admins: all), as the people picker does. */
export async function shareTargets(user: User) {
  const [t, s, counts] = await Promise.all([
    db.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.workspaceId, user.workspaceId)).orderBy(asc(teams.name)),
    db.select({ id: teamspaces.id, name: teamspaces.name }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), user.role === "owner" || user.role === "admin" ? undefined : sql`exists (select 1 from teamspace_members me where me.teamspace_id = ${teamspaces.id} and me.user_id = ${user.id})`)).orderBy(asc(teamspaces.name)),
    memberCounts(user.workspaceId),
  ]);
  return { groups: t.map((x) => ({ ...x, members: counts.team.get(x.id) ?? 0 })), teamspaces: s.map((x) => ({ ...x, members: counts.teamspace.get(x.id) ?? 0 })) };
}

/** Everything the Share dialog shows. Owner only (a share is the owner's to give). */
export async function getSharing(user: User, meetingId: string) {
  await requireMeeting(user, meetingId, "full");
  const meta = await workspaceMeta(user.workspaceId);
  const sec = readSecurity(meta.raw);
  const rows = await db
    .select({ shareId: pageShares.id, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, teamId: pageShares.teamId, level: pageShares.level, userName: users.name, email: users.email, role: users.role, tsName: teamspaces.name, teamName: teams.name, teamKind: teams.kind, scope: meetingShareScopes })
    .from(pageShares)
    .leftJoin(users, eq(users.id, pageShares.userId))
    .leftJoin(teamspaces, eq(teamspaces.id, pageShares.teamspaceId))
    .leftJoin(teams, eq(teams.id, pageShares.teamId))
    .leftJoin(meetingShareScopes, eq(meetingShareScopes.shareId, pageShares.id))
    .where(eq(pageShares.pageId, meetingId))
    .orderBy(asc(pageShares.createdAt));
  const counts = await memberCounts(user.workspaceId);
  const shares: ShareRow[] = rows.map((r) => {
    const guest = r.role === "guest" || r.teamKind === "clients";
    const kind = r.userId ? "user" : r.teamId ? "team" : "teamspace";
    const id = (r.userId ?? r.teamId ?? r.teamspaceId)!;
    return { shareId: r.shareId, kind, id, name: r.userName ?? r.teamName ?? r.tsName ?? "Someone", email: r.email, guest, shareAgain: guest && !r.scope?.isGuest, members: kind === "user" ? null : (counts[kind].get(id) ?? 0), level: r.level, scope: fromRow(r.scope, guest), expiresOn: r.scope?.expiresAt ? expiryDay(r.scope.expiresAt, meta.timeZone) : null };
  });
  return { shares, limits: limitsOf(sec, user), path: `/meetings/${meetingId}`, today: new Intl.DateTimeFormat("en-CA", { timeZone: meta.timeZone }).format(new Date()) };
}

const shareInput = z.object({
  principals: z.array(z.object({ kind: z.enum(["user", "team", "teamspace"]), id: uuid })).max(50).default([]),
  /** Typed addresses: someone without an account becomes a guest (peopleByEmail). */
  emails: z.array(z.string().trim().toLowerCase().refine(isEmail, "Check the email addresses.")).max(MAX_RECIPIENTS, `Add ${MAX_RECIPIENTS} addresses or fewer at a time.`).default([]),
  level: z.enum(SHARE_LEVELS).default("view"),
  scope: shareScopeInput.partial().optional(),
  expiresOn: z.iso.date("Use a valid date.").nullable().optional(),
}).refine((v) => v.principals.length + v.emails.length, "Pick someone to share with.");

function checkClient(sec: Security, user: User, level: Level) {
  if (!sec.allowGuests) throw new MeetingError("FORBIDDEN", "Guests are turned off for this organisation. An owner can turn them on in Security.");
  if (!canShareWithClients(sec, user.role)) throw new MeetingError("FORBIDDEN", "Only owners and admins can share with guests in this organisation.");
  if (rank(level) > rank(sec.clientMaxLevel)) throw new MeetingError("VALIDATION", `Guests can have at most "${sec.clientMaxLevel === "view" ? "Can view" : sec.clientMaxLevel === "comment" ? "Can comment" : "Can edit"}" in this organisation.`);
}
/** The end of that day in the organisation's zone; sending the day a share already has leaves its stored moment alone. */
const endOf = (day: string | null | undefined, timeZone: string, current: Date | null = null) => {
  const d = keepExpiry(current, day, timeZone);
  if (d && d.getTime() <= Date.now()) throw new MeetingError("VALIDATION", "Pick a day from today on.");
  return d;
};

/** Shares the meeting with people (members and guests), teams (groups) and teamspaces. An existing share changes to the new level and scope. */
export async function shareMeeting(user: User, meetingId: string, raw: unknown) {
  const a = await requireMeeting(user, meetingId, "full");
  const v = shareInput.parse(raw);
  const meta = await workspaceMeta(user.workspaceId);
  const sec = readSecurity(meta.raw);
  const expiresAt = endOf(v.expiresOn, meta.timeZone);
  // Checked before any account is made; a member's address passes through the same check below as a picked member would.
  const outside = v.emails.length ? new Set(v.emails).size - (await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, user.workspaceId), inArray(users.email, v.emails)))).length : 0;
  if (outside) checkClient(sec, user, v.level);
  const byEmail = await peopleByEmail(user, [...new Set(v.emails)]);
  const userIds = [...new Set([...v.principals.filter((p) => p.kind === "user").map((p) => p.id), ...byEmail])];
  const tsIds = [...new Set(v.principals.filter((p) => p.kind === "teamspace").map((p) => p.id))];
  const teamIds = [...new Set(v.principals.filter((p) => p.kind === "team").map((p) => p.id))];
  if (userIds.includes(a.meeting.ownerUserId)) throw new MeetingError("VALIDATION", "The owner already has full access.");
  const [people, spaces, groups] = await Promise.all([
    userIds.length ? db.select({ id: users.id, role: users.role }).from(users).where(and(inArray(users.id, userIds), eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt))) : [],
    tsIds.length ? db.select({ id: teamspaces.id }).from(teamspaces).where(and(inArray(teamspaces.id, tsIds), eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt))) : [],
    teamIds.length ? db.select({ id: teams.id, kind: teams.kind }).from(teams).where(and(inArray(teams.id, teamIds), eq(teams.workspaceId, user.workspaceId))) : [],
  ]);
  if (people.length !== userIds.length || spaces.length !== tsIds.length || groups.length !== teamIds.length) throw new MeetingError("VALIDATION", "Someone you picked isn't in this organisation.");
  // A clients group is its guests: the same rules and the same default scope as sharing with a guest (7.6).
  if (people.some((p) => p.role === "guest") || groups.some((g) => g.kind === "clients")) checkClient(sec, user, v.level);
  const created: string[] = [];
  await db.transaction(async (tx) => {
    const put = async (target: { userId: string } | { teamspaceId: string } | { teamId: string }, guest: boolean) => {
      const col = "userId" in target ? pageShares.userId : "teamId" in target ? pageShares.teamId : pageShares.teamspaceId;
      const where = and(eq(pageShares.pageId, meetingId), eq(col, Object.values(target)[0]));
      const [ex] = await tx.select({ id: pageShares.id, expiresAt: pageShares.expiresAt }).from(pageShares).where(where);
      const ends = endOf(v.expiresOn, meta.timeZone, ex?.expiresAt);
      let shareId = ex?.id;
      if (shareId) await tx.update(pageShares).set({ level: v.level, expiresAt: ends }).where(eq(pageShares.id, shareId));
      else {
        [{ id: shareId }] = await tx.insert(pageShares).values({ pageId: meetingId, ...target, level: v.level, expiresAt: ends, createdBy: user.id }).returning({ id: pageShares.id });
        if ("userId" in target) created.push(target.userId);
        else if ("teamId" in target && guest) created.push(...(await tx.select({ id: teamMembers.userId }).from(teamMembers).innerJoin(users, eq(users.id, teamMembers.userId)).where(and(eq(teamMembers.teamId, target.teamId), eq(users.active, true), isNull(users.removedAt)))).map((m) => m.id));
      }
      const [cur] = await tx.select().from(meetingShareScopes).where(eq(meetingShareScopes.shareId, shareId));
      // A row made before they were a guest is not carried over: sharing again starts from the client defaults.
      const next = { ...fromRow(cur && (!guest || cur.isGuest) ? cur : null, guest), ...(v.scope ?? {}) };
      const row = { ...toRow(next), isGuest: guest, expiresAt: ends, updatedAt: new Date() };
      await tx.insert(meetingShareScopes).values({ meetingId, shareId, createdBy: user.id, ...row }).onConflictDoUpdate({ target: meetingShareScopes.shareId, set: row });
    };
    for (const p of people) await put({ userId: p.id }, p.role === "guest");
    for (const t of spaces) await put({ teamspaceId: t.id }, false);
    for (const t of groups) await put({ teamId: t.id }, t.kind === "clients");
    await notify(tx, { workspaceId: user.workspaceId, userIds: created, actorId: user.id, meetingId, sourceId: `meeting-share:${meetingId}`, subject: (t) => t("sharedWithYou", { title: a.title || t("untitled") }) });
    await meetingAudit(tx, user, meetingId, "shared", { users: userIds, teamspaces: tsIds, teams: teamIds, level: v.level, guests: people.filter((p) => p.role === "guest").length });
  });
  return { shared: people.length + spaces.length + groups.length };
}

const patchInput = z.object({ level: z.enum(SHARE_LEVELS).optional(), scope: shareScopeInput.partial().optional(), expiresOn: z.iso.date().nullable().optional() });

/** Changes one share's level, scope or end date. A guest stays within the organisation's cap. */
export async function updateShare(user: User, meetingId: string, shareId: string, raw: unknown) {
  await requireMeeting(user, meetingId, "full");
  const v = patchInput.parse(raw);
  const [row] = await db
    .select({ share: pageShares, role: users.role, teamKind: teams.kind, scope: meetingShareScopes })
    .from(pageShares)
    .leftJoin(users, eq(users.id, pageShares.userId))
    .leftJoin(teams, eq(teams.id, pageShares.teamId))
    .leftJoin(meetingShareScopes, eq(meetingShareScopes.shareId, pageShares.id))
    .where(and(eq(pageShares.id, uuid.parse(shareId)), eq(pageShares.pageId, meetingId)));
  if (!row) throw new MeetingError("NOT_FOUND", "This share was removed.");
  const guest = row.role === "guest" || row.teamKind === "clients";
  const level = v.level ?? row.share.level;
  if (guest && v.level) checkClient(readSecurity((await workspaceMeta(user.workspaceId)).raw), user, level);
  const next = { ...fromRow(row.scope && (!guest || row.scope.isGuest) ? row.scope : null, guest), ...(v.scope ?? {}) };
  const values = { ...toRow(next), isGuest: guest, ...(v.expiresOn !== undefined ? { expiresAt: endOf(v.expiresOn, (await workspaceMeta(user.workspaceId)).timeZone, row.share.expiresAt) } : {}), updatedAt: new Date() };
  await db.transaction(async (tx) => {
    if (v.level || v.expiresOn !== undefined) await tx.update(pageShares).set({ level, ...(v.expiresOn !== undefined ? { expiresAt: values.expiresAt } : {}) }).where(eq(pageShares.id, row.share.id));
    await tx.insert(meetingShareScopes).values({ meetingId, shareId: row.share.id, createdBy: user.id, ...values }).onConflictDoUpdate({ target: meetingShareScopes.shareId, set: values });
    await meetingAudit(tx, user, meetingId, "share_changed", { shareId, level, guest });
  });
}

/** Stops a share at once; a client's attendee row goes with it. */
export async function removeShare(user: User, meetingId: string, shareId: string) {
  await requireMeeting(user, meetingId, "full");
  const [share] = await db.select().from(pageShares).where(and(eq(pageShares.id, uuid.parse(shareId)), eq(pageShares.pageId, meetingId)));
  if (!share) return;
  await db.transaction(async (tx) => {
    await tx.delete(pageShares).where(eq(pageShares.id, share.id));
    if (share.userId) await tx.delete(meetingAttendees).where(and(eq(meetingAttendees.meetingId, meetingId), eq(meetingAttendees.guestUserId, share.userId)));
    await meetingAudit(tx, user, meetingId, "share_removed", { userId: share.userId, teamspaceId: share.teamspaceId, teamId: share.teamId });
  });
}

/**
 * "View as client": exactly what a client with this scope would be shown, from the same data. Parts that are off are
 * listed as hidden, with no content in the result at all.
 */
export async function previewAsClient(user: User, meetingId: string, raw: unknown) {
  const a = await requireMeeting(user, meetingId, "full");
  const sc = shareScopeInput.partial().parse(raw ?? {});
  const d = defaultShareScope(true);
  const s = { ...d, ...sc };
  const scope: Scope = { summary: true, action_items: s.action_items, notes: s.notes, transcript: s.transcript, audio: s.audio };
  const reveal: Reveal = { agenda: s.agenda, join_link: s.join_link, attendees: s.attendees };
  const m = a.meeting;
  const live = m.status === "scheduled" || m.status === "recording" || m.status === "paused";
  const [[summary], items, attendees] = await Promise.all([
    db.select({ overview: meetingSummaries.overview, keyPoints: meetingSummaries.keyPoints }).from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, meetingId), eq(meetingSummaries.isCurrent, true))),
    scope.action_items ? db.select({ text: meetingActionItems.text }).from(meetingActionItems).where(eq(meetingActionItems.meetingId, meetingId)).limit(30) : [],
    reveal.attendees ? db.select({ name: meetingAttendees.displayName }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId)) : [],
  ]);
  return {
    title: a.title,
    parts: clientParts(scope, reveal),
    summary: summary ? { overview: summary.overview, keyPoints: summary.keyPoints } : null,
    actionItems: items.map((i) => i.text),
    agenda: reveal.agenda ? m.agenda : null,
    location: reveal.agenda ? m.location : null,
    joinUrl: reveal.join_link && live ? m.joinUrl : null,
    attendees: attendees.map((x) => x.name),
  };
}
