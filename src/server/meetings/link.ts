/*
 * 7.3 phase B: the meeting's video link. Creation runs after the meeting is saved (platform_status "pending"), so a slow
 * or failed provider never loses the meeting; the result is ready, needs_connection (add a key or connect) or failed
 * (plain message, retry). Share to attendees is an in-app notification only; nothing is sent outside.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { PLATFORM_LABEL, type PlatformId } from "../../lib/integrations";
import { db, schema } from "../db";
import { MeetingError, meetingAudit, notify, requireMeeting, workspaceMeta, type User } from "./core";
import { PLATFORMS, type LinkResult } from "./platforms";

const { meetings, meetingAttendees, pages, users } = schema;
type Fetch = typeof fetch;

/** Creates the link on `platform` for a saved meeting and stores the outcome. Never throws. */
export async function attachLink(user: User, meetingId: string, platform: PlatformId, f?: Fetch): Promise<LinkResult> {
  const set = (v: Partial<typeof meetings.$inferInsert>) => db.update(meetings).set({ ...v, updatedAt: new Date() }).where(eq(meetings.id, meetingId));
  await set({ platform, platformStatus: "pending", platformError: null, joinUrl: null });
  let r: LinkResult;
  try {
    const [row] = await db.select({ m: meetings, title: pages.title }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(eq(meetings.id, meetingId));
    const { timeZone } = await workspaceMeta(user.workspaceId);
    const emails = await db.select({ email: users.email }).from(meetingAttendees).innerJoin(users, eq(users.id, meetingAttendees.userId)).where(and(eq(meetingAttendees.meetingId, meetingId), isNotNull(meetingAttendees.userId)));
    const startsAt = row.m.status === "scheduled" ? row.m.heldAt : new Date();
    const endsAt = row.m.scheduledEnd ?? new Date(startsAt.getTime() + 60 * 60_000);
    r = await PLATFORMS[platform].createLink({ workspaceId: user.workspaceId, userId: user.id, email: user.email }, { title: row.title || "Meeting", startsAt, endsAt, timeZone: row.m.timeZone || timeZone, attendeeEmails: emails.map((e) => e.email).filter((e) => e !== user.email) }, f);
  } catch {
    r = { ok: false, reason: "failed", message: `${PLATFORM_LABEL[platform]} couldn't create the link. Try again.` };
  }
  if (r.ok) await set({ platform, platformStatus: "ready", joinUrl: r.joinUrl, platformMeetingId: r.platformMeetingId, externalEventId: r.externalEventId ?? null, externalCalendarId: r.externalCalendarId ?? null, platformCreatedBy: user.id, platformError: null });
  else await set({ platform, platformStatus: r.reason === "failed" ? "failed" : "needs_connection", platformError: r.message, joinUrl: null });
  await meetingAudit(db, user, meetingId, "link", { platform, status: r.ok ? "ready" : r.reason });
  return r;
}

/** New link (the same platform unless one is given). Editors only. */
export async function regenerateLink(user: User, meetingId: string, platform?: PlatformId) {
  const a = await requireMeeting(user, meetingId, "edit");
  const p = platform ?? (a.meeting.platform === "none" || a.meeting.platform === "other" ? "jitsi" : (a.meeting.platform as PlatformId));
  return attachLink(user, meetingId, p);
}

export async function removeLink(user: User, meetingId: string) {
  await requireMeeting(user, meetingId, "edit");
  await db.update(meetings).set({ platform: "none", platformStatus: "none", joinUrl: null, platformMeetingId: null, platformError: null, externalEventId: null, externalCalendarId: null, updatedAt: new Date() }).where(eq(meetings.id, meetingId));
  await meetingAudit(db, user, meetingId, "link_removed");
}

/**
 * Tells the current attendees with accounts that the link is ready (in-app notification; the link itself is on the
 * meeting page). Phase C adds drag-and-drop to individual people: it should call notifyLinkTo.
 */
export async function shareJoinLink(user: User, meetingId: string) {
  const a = await requireMeeting(user, meetingId, "edit");
  if (!a.meeting.joinUrl) throw new MeetingError("CONFLICT", "This meeting has no link to share yet.");
  const ids = (await db.select({ id: meetingAttendees.userId }).from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, meetingId), isNotNull(meetingAttendees.userId)))).flatMap((r) => (r.id ? [r.id] : []));
  return notifyLinkTo(user, meetingId, a.title, ids);
}

/** The hook phase C's drop targets use: an in-app note to these people, nothing else. */
export async function notifyLinkTo(user: User, meetingId: string, title: string, userIds: string[]) {
  const to = userIds.filter((id) => id !== user.id);
  await notify(db, { workspaceId: user.workspaceId, userIds: to, actorId: user.id, meetingId, sourceId: `meeting-link:${meetingId}:${Date.now()}`, subject: `shared the join link for ${title}` });
  await meetingAudit(db, user, meetingId, "link_shared", { count: to.length });
  return { notified: to.length };
}
