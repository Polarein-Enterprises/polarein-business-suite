/*
 * 7.3 phase C: who is in a meeting. Picker data (members, guests, teamspaces), adding and removing attendees, roles
 * (Editor = host, Attendee, Viewer), RSVP, owner transfer, and in-app invitations. A guest (client) is an attendee row
 * plus a client-scoped share, and only when the organisation allows it (Allow guests, Members can share with guests).
 * Nothing here sends email: invitations are Inbox notifications.
 */
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { atLeast } from "../../lib/access";
import { canShareWithClients, readSecurity } from "../../lib/org-security";
import { db, schema } from "../db";
import { rehome } from "../page-tree";
import { emailFor } from "../email-for";
import { MeetingError, meetingAudit, notify, requireMeeting, workspaceMeta, type Q, type User } from "./core";

const { meetings, meetingAttendees, meetingNotes, meetingShareScopes, pages, pageShares, teamspaceMembers, teamspaces, users } = schema;
const uuid = z.uuid();

export const ATTENDEE_ROLES = ["host", "attendee", "optional", "viewer"] as const;
export type AttendeeRole = (typeof ATTENDEE_ROLES)[number];
/** What the roles are called on screen: Owner is meetings.owner_user_id, "host" is the Editor. */
export const ROLE_LABEL: Record<AttendeeRole, string> = { host: "Editor", attendee: "Attendee", optional: "Optional", viewer: "Viewer" };
export const RSVPS = ["accepted", "tentative", "declined"] as const;
export const RSVP_LABEL = { pending: "No reply", accepted: "Yes", tentative: "Maybe", declined: "No" } as const;

export type PickerPerson = { id: string; name: string; email: string; guest: boolean; teamspaceIds: string[] };
export type PickerData = { people: PickerPerson[]; teamspaces: { id: string; name: string; memberIds: string[] }[]; canShareWithClients: boolean; clientMaxLevel: "view" | "comment" | "edit" };

/**
 * Who the person can pick: active members (never removed), guests only when they may share with clients, and the
 * teamspaces they belong to (admins: all) with their members, so a whole teamspace can be added at once.
 */
export async function pickerData(user: User): Promise<PickerData> {
  const sec = readSecurity((await workspaceMeta(user.workspaceId)).raw);
  const clients = canShareWithClients(sec, user.role);
  const rows = await db
    .select({ id: users.id, name: users.name, email: emailFor(user), role: users.role })
    .from(users)
    .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt), clients ? undefined : ne(users.role, "guest")))
    .orderBy(asc(users.name));
  const ids = new Set(rows.map((r) => r.id));
  const mine = user.role === "owner" || user.role === "admin" ? undefined : sql`exists (select 1 from teamspace_members me where me.teamspace_id = ${teamspaces.id} and me.user_id = ${user.id})`;
  const ts = await db
    .select({ id: teamspaces.id, name: teamspaces.name })
    .from(teamspaces)
    .where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), mine))
    .orderBy(asc(teamspaces.name));
  const members = ts.length ? await db.select({ t: teamspaceMembers.teamspaceId, u: teamspaceMembers.userId, role: teamspaceMembers.role }).from(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, ts.map((t) => t.id))) : [];
  // A guest account that sits in a teamspace is not added with the teamspace: clients are picked by name.
  const guestIds = new Set(rows.filter((r) => r.role === "guest").map((r) => r.id));
  return {
    people: rows.map((r) => ({ id: r.id, name: r.name, email: r.email, guest: r.role === "guest", teamspaceIds: members.filter((m) => m.u === r.id).map((m) => m.t) })),
    teamspaces: ts.map((t) => ({ id: t.id, name: t.name, memberIds: members.filter((m) => m.t === t.id && ids.has(m.u) && !guestIds.has(m.u) && m.role !== "guest").map((m) => m.u) })),
    canShareWithClients: clients,
    clientMaxLevel: sec.clientMaxLevel,
  };
}

/** The default client share: view, summary and action items, with agenda, join link and attendee names (plan 4.2). */
export const CLIENT_SHARE_DEFAULTS = { includeActionItems: true, includeNotes: false, includeTranscript: false, includeAudio: false, includeAgenda: true, includeJoinLink: true, includeAttendees: true } as const;

/** Makes a client share for a guest account: view level (or less if the organisation's cap is lower), default scope. Keeps an existing share. */
export async function ensureClientShare(tx: Q, user: User, meetingId: string, guestId: string) {
  const [ex] = await tx.select({ id: pageShares.id }).from(pageShares).where(and(eq(pageShares.pageId, meetingId), eq(pageShares.userId, guestId)));
  if (ex) {
    // A share made before they were a guest opens nothing: adding them again shares it with the client defaults.
    const row = { isGuest: true, ...CLIENT_SHARE_DEFAULTS };
    await tx.insert(meetingShareScopes).values({ meetingId, shareId: ex.id, createdBy: user.id, ...row }).onConflictDoUpdate({ target: meetingShareScopes.shareId, set: row, setWhere: eq(meetingShareScopes.isGuest, false) });
    return ex.id;
  }
  const [share] = await tx.insert(pageShares).values({ pageId: meetingId, userId: guestId, level: "view", createdBy: user.id }).returning({ id: pageShares.id });
  await tx.insert(meetingShareScopes).values({ meetingId, shareId: share.id, createdBy: user.id, isGuest: true, ...CLIENT_SHARE_DEFAULTS });
  return share.id;
}

const addInput = z.object({ userIds: z.array(uuid).min(1, "Pick someone to add.").max(50, "Add up to 50 people at a time."), role: z.enum(ATTENDEE_ROLES).default("attendee") });

/**
 * Adds people (members and, where allowed, guests) as attendees, keeping the ones already there. Each new person gets
 * an Inbox invitation. A guest also gets a client share (only the owner may add one, and only when the organisation allows it).
 * Only the owner chooses the role: an editor's additions are Viewers, so editors can't hand out edit rights.
 */
export async function addAttendees(user: User, meetingId: string, raw: unknown) {
  const a = await requireMeeting(user, meetingId, "edit");
  const v = addInput.parse(raw);
  const ids = [...new Set(v.userIds)];
  const people = await db.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt), inArray(users.id, ids)));
  if (people.length !== ids.length) throw new MeetingError("VALIDATION", "Someone you picked isn't in this organisation.");
  const guests = people.filter((p) => p.role === "guest");
  if (guests.length) {
    const sec = readSecurity((await workspaceMeta(user.workspaceId)).raw);
    if (!sec.allowGuests) throw new MeetingError("FORBIDDEN", "Guests are turned off for this organisation. An owner can turn them on in Security.");
    if (!canShareWithClients(sec, user.role)) throw new MeetingError("FORBIDDEN", "Only owners and admins can share with guests in this organisation.");
    if (!atLeast(a.level, "full")) throw new MeetingError("FORBIDDEN", "Only the meeting's owner can add a client.");
  }
  const before = await db.select({ userId: meetingAttendees.userId }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId));
  const have = new Set(before.map((b) => b.userId));
  const fresh = people.filter((p) => !have.has(p.id) && p.id !== a.meeting.ownerUserId);
  if (before.length + fresh.length > 50) throw new MeetingError("LIMIT", "A meeting has at most 50 attendees.");
  await db.transaction(async (tx) => {
    if (fresh.length)
      await tx.insert(meetingAttendees).values(fresh.map((p) => ({ meetingId, userId: p.id, displayName: p.name.slice(0, 80) || p.email.slice(0, 80), email: p.email, guestUserId: p.role === "guest" ? p.id : null, role: a.isOwner ? v.role : "viewer", invitedAt: new Date(), invitedVia: "in_app", addedBy: user.id }))).onConflictDoNothing();
    for (const g of fresh.filter((p) => p.role === "guest")) await ensureClientShare(tx, user, meetingId, g.id);
    await notify(tx, { workspaceId: user.workspaceId, userIds: fresh.map((p) => p.id), actorId: user.id, meetingId, sourceId: `meeting-invite:${meetingId}`, subject: (t) => t("invitedTo", { title: a.title || t("aMeeting") }), message: (t) => t("sayIfYouCanCome"), invite: true });
    if (fresh.length) await meetingAudit(tx, user, meetingId, "attendees_added", { users: fresh.map((p) => p.id), guests: fresh.filter((p) => p.role === "guest").length });
  });
  if (fresh.length) await (await import("./calendar")).pushAttendees(user, meetingId);
  return { added: fresh.length, skipped: people.length - fresh.length };
}

/** Removes an attendee. The owner can't be removed. A removed client loses their share too, at once. */
export async function removeAttendee(user: User, meetingId: string, attendeeId: string) {
  const a = await requireMeeting(user, meetingId, "edit");
  const [row] = await db.select().from(meetingAttendees).where(and(eq(meetingAttendees.id, uuid.parse(attendeeId)), eq(meetingAttendees.meetingId, meetingId)));
  if (!row) throw new MeetingError("NOT_FOUND", "That attendee isn't in this meeting.");
  if (row.userId === a.meeting.ownerUserId) throw new MeetingError("VALIDATION", "The owner can't be removed. Transfer ownership first.");
  if (row.guestUserId && !atLeast(a.level, "full")) throw new MeetingError("FORBIDDEN", "Only the meeting's owner can remove a client.");
  await db.transaction(async (tx) => {
    await tx.delete(meetingAttendees).where(eq(meetingAttendees.id, row.id));
    if (row.guestUserId) await tx.delete(pageShares).where(and(eq(pageShares.pageId, meetingId), eq(pageShares.userId, row.guestUserId)));
    await meetingAudit(tx, user, meetingId, "attendee_removed", { userId: row.userId, name: row.displayName });
  });
  await (await import("./calendar")).pushAttendees(user, meetingId);
}

/** Editor, Attendee, Optional or Viewer. Owner only: it decides what the person can do. */
export async function setAttendeeRole(user: User, meetingId: string, attendeeId: string, role: unknown) {
  const a = await requireMeeting(user, meetingId, "full");
  const r = z.enum(ATTENDEE_ROLES).parse(role);
  const [row] = await db.select().from(meetingAttendees).where(and(eq(meetingAttendees.id, uuid.parse(attendeeId)), eq(meetingAttendees.meetingId, meetingId)));
  if (!row) throw new MeetingError("NOT_FOUND", "That attendee isn't in this meeting.");
  if (row.userId === a.meeting.ownerUserId) throw new MeetingError("VALIDATION", "The owner's role changes by transferring ownership.");
  if (row.guestUserId) throw new MeetingError("VALIDATION", "A client's access is set in Share, not by role.");
  if (row.isExternal) throw new MeetingError("VALIDATION", "Someone outside the firm has no account, so there is no access to set.");
  await db.update(meetingAttendees).set({ role: r, updatedAt: new Date() }).where(eq(meetingAttendees.id, row.id));
  await meetingAudit(db, user, meetingId, "attendee_role", { userId: row.userId, role: r });
}

/**
 * Your own reply: Yes, Maybe or No (accepted, tentative, declined). The owner hears about it in the Inbox, and your
 * invitation is marked read. Works for a client who has been added with a share too.
 */
export async function respondRsvp(user: User, meetingId: string, rsvp: unknown) {
  const a = await requireMeeting(user, meetingId, "view");
  const r = z.enum(RSVPS).parse(rsvp);
  const [row] = await db.select({ id: meetingAttendees.id, rsvp: meetingAttendees.rsvp }).from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, meetingId), eq(meetingAttendees.userId, user.id)));
  if (!row) throw new MeetingError("VALIDATION", "You aren't on this meeting's attendee list.");
  if (row.rsvp === r) return { rsvp: r };
  await db.transaction(async (tx) => {
    await tx.update(meetingAttendees).set({ rsvp: r, updatedAt: new Date() }).where(eq(meetingAttendees.id, row.id));
    await tx.update(schema.notifications).set({ readAt: sql`coalesce(${schema.notifications.readAt}, now())` }).where(and(eq(schema.notifications.userId, user.id), eq(schema.notifications.sourceId, `meeting-invite:${meetingId}`)));
    await notify(tx, { workspaceId: user.workspaceId, userIds: [a.meeting.ownerUserId], actorId: user.id, meetingId, sourceId: `meeting-rsvp:${meetingId}:${user.id}:${Date.now()}`, subject: (t) => t("replied", { rsvp: r, title: a.title || t("yourMeeting") }) });
    await meetingAudit(tx, user, meetingId, "rsvp", { rsvp: r });
  });
  return { rsvp: r };
}

/**
 * Hands the meeting to another member. Owner only (an admin uses take over). The new owner must be an active, non-guest
 * member; the previous owner stays as an Editor. Their own shares and attendee rows are tidied so nobody appears twice.
 */
export async function transferOwnership(user: User, meetingId: string, toUserId: string) {
  const a = await requireMeeting(user, meetingId, "full");
  if (!a.isOwner) throw new MeetingError("FORBIDDEN", "Only the meeting's owner can transfer it.");
  const to = uuid.parse(toUserId);
  if (to === user.id) throw new MeetingError("VALIDATION", "You already own this meeting.");
  const [target] = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.id, to), eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt), ne(users.role, "guest")));
  if (!target) throw new MeetingError("VALIDATION", "Pick a member of this organisation. Clients can't own a meeting.");
  await db.transaction(async (tx) => {
    await rehome(tx, { workspaceId: user.workspaceId, pageId: meetingId, home: { ownerId: to } });
    await tx.update(meetings).set({ ownerUserId: to, updatedAt: new Date() }).where(eq(meetings.id, meetingId));
    await tx.delete(pageShares).where(and(eq(pageShares.pageId, meetingId), eq(pageShares.userId, to)));
    const mk = (u: { id: string; name: string }, role: AttendeeRole) => ({ meetingId, userId: u.id, displayName: u.name.slice(0, 80) || "Member", role, addedBy: user.id });
    await tx.insert(meetingAttendees).values([mk(target, "host"), mk(user, "host")]).onConflictDoNothing();
    await tx.update(meetingAttendees).set({ role: "host", updatedAt: new Date() }).where(and(eq(meetingAttendees.meetingId, meetingId), inArray(meetingAttendees.userId, [to, user.id])));
    await tx.insert(meetingNotes).values({ meetingId, userId: to, content: [] }).onConflictDoNothing();
    await notify(tx, { workspaceId: user.workspaceId, userIds: [to], actorId: user.id, meetingId, sourceId: `meeting-owner:${meetingId}:${Date.now()}`, subject: (t) => t("madeOwner", { title: a.title || t("aMeeting") }) });
    await meetingAudit(tx, user, meetingId, "owner_transferred", { from: user.id, to });
  });
}

/**
 * The accounts behind typed addresses, for Share. Someone already here keeps their account; anyone else gets a guest account
 * through the organisation's own invite rules. Someone who was removed is not brought back this way.
 */
export async function peopleByEmail(user: User, emails: string[]): Promise<string[]> {
  if (!emails.length) return [];
  const read = () => db.select({ id: users.id, email: users.email, active: users.active, removedAt: users.removedAt }).from(users).where(and(eq(users.workspaceId, user.workspaceId), inArray(users.email, emails)));
  const have = await read();
  const gone = have.find((u) => !u.active || u.removedAt);
  if (gone) throw new MeetingError("VALIDATION", `${gone.email} was removed from this organisation. An admin can bring them back in Settings, People.`);
  const fresh = emails.filter((e) => !have.some((u) => u.email === e));
  if (!fresh.length) return have.map((u) => u.id);
  const { inviteInto, OrgRefusal } = await import("../org");
  try {
    await db.transaction((tx) => inviteInto(user, { emails: fresh, role: "guest", teamIds: [], teamspaceIds: [] }, tx));
  } catch (e) {
    if (e instanceof OrgRefusal) throw new MeetingError("FORBIDDEN", e.message);
    throw e;
  }
  const all = await read();
  if (all.length !== emails.length) throw new MeetingError("VALIDATION", "Check the email addresses.");
  return all.map((u) => u.id);
}

/**
 * "Add a client by email" for someone with no account yet: creates a guest account through the organisation's own invite
 * rules (refused when guests are off or the person may not invite), then adds them as a client attendee. No email is sent:
 * an admin sends the sign-in link from Settings, People.
 */
export async function inviteClient(user: User, meetingId: string, raw: unknown) {
  await requireMeeting(user, meetingId, "full");
  const v = z.object({ email: z.email("Enter a valid email address.").max(200), name: z.string().trim().max(80).optional() }).parse(raw);
  const email = v.email.trim().toLowerCase();
  const { inviteInto, OrgRefusal } = await import("../org");
  try {
    await db.transaction((tx) => inviteInto(user, { emails: [email], role: "guest", teamIds: [], teamspaceIds: [] }, tx));
  } catch (e) {
    if (e instanceof OrgRefusal) throw new MeetingError("FORBIDDEN", e.message);
    throw e;
  }
  const [g] = await db.select({ id: users.id, role: users.role, name: users.name }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.email, email)));
  if (!g || g.role !== "guest") throw new MeetingError("VALIDATION", "That email belongs to a member of the organisation. Pick them from the list instead.");
  if (v.name && g.name === email.split("@")[0]) await db.update(users).set({ name: v.name }).where(eq(users.id, g.id));
  return addAttendees(user, meetingId, { userIds: [g.id] });
}
