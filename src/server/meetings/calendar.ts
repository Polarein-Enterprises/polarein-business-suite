/*
 * 7.3 phase F: keeping the provider's calendar event in step with a planned meeting, and the in-app "record this?"
 * prompt (MT-18). Changes are pushed with sendUpdates=none (Google emails nobody; with Email invitations on, PBS sends the invitation, update or cancellation from the organiser's own Gmail) and never throw: when the
 * provider can't be reached or isn't connected, the meeting still changes here and `platform_error` says what
 * wasn't updated. Without the 7.4 calendar tables the only calendar events are the ones PBS made on Google for a
 * Meet meeting; calendar_event contexts wait for 7.4 (resolveContext refuses them).
 */
import { and, asc, between, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { MeetingError, meetingAudit, requireMeeting, workspaceMeta, type User } from "./core";
import { attendeeEmails, pbsUrl } from "./link";
import { PLATFORMS, type EventRef, type PlatformCtx } from "./platforms";
import type { PlatformId } from "../../lib/integrations";
import { autoStartDue, MIC_NOTICE_LEAD_MS } from "../../lib/meetings/notetaker";

const { meetings, pages, users } = schema;
type Fetch = typeof fetch;

/** Whose connection owns the provider event: whoever created the link (their Google), else the actor. */
async function eventCtx(actor: User, createdBy: string | null): Promise<PlatformCtx> {
  if (!createdBy || createdBy === actor.id) return { workspaceId: actor.workspaceId, userId: actor.id, email: actor.email };
  const [u] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, createdBy));
  return u ? { workspaceId: actor.workspaceId, userId: u.id, email: u.email } : { workspaceId: actor.workspaceId, userId: actor.id, email: actor.email };
}

const note = (meetingId: string, platformError: string | null) => db.update(meetings).set({ platformError, updatedAt: new Date() }).where(eq(meetings.id, meetingId));

/**
 * Pushes a rename, move or cancellation to the provider event (Google Calendar, Zoom, Teams). Returns true when
 * nothing needed doing or it worked; false when the provider couldn't be updated (the reason is on the meeting).
 */
export async function pushProviderChange(actor: User, meetingId: string, kind: "update" | "cancel", f?: Fetch): Promise<boolean> {
  const [row] = await db.select({ m: meetings, title: pages.title }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(eq(meetings.id, meetingId));
  if (!row || row.m.platform === "none" || row.m.platform === "other" || row.m.platformStatus !== "ready") return true;
  const adapter = PLATFORMS[row.m.platform as PlatformId];
  const notify = row.m.options.emailInvites === true;
  const ref: EventRef = { externalEventId: row.m.externalEventId, platformMeetingId: row.m.platformMeetingId, notify };
  try {
    const ctx = await eventCtx(actor, row.m.platformCreatedBy);
    const { timeZone } = await workspaceMeta(actor.workspaceId);
    const endsAt = row.m.scheduledEnd ?? new Date(row.m.heldAt.getTime() + 60 * 60_000);
    const r =
      kind === "cancel"
        ? await (adapter.cancelLink?.(ctx, ref, f) ?? Promise.resolve({ ok: true as const }))
        : await (adapter.updateLink?.(ctx, ref, { title: row.title || "Meeting", startsAt: row.m.heldAt, endsAt, timeZone: row.m.timeZone || timeZone, attendeeEmails: notify ? (await attendeeEmails(meetingId)).filter((e) => e !== actor.email) : [], notify, pbsUrl: pbsUrl(meetingId), waitingRoom: row.m.options.waitingRoom === true, agenda: row.m.agenda }, f) ?? Promise.resolve({ ok: true as const }));
    if (!r.ok) {
      await note(meetingId, r.message);
      await meetingAudit(db, actor, meetingId, "provider_sync_failed", { kind, platform: row.m.platform });
      return false;
    }
    if (row.m.platformError) await note(meetingId, null);
    if (adapter.updateLink || adapter.cancelLink) await meetingAudit(db, actor, meetingId, kind === "cancel" ? "provider_cancelled" : "provider_updated", { platform: row.m.platform });
    return true;
  } catch {
    await note(meetingId, "The calendar event couldn't be updated. The meeting changed here but not there.");
    return false;
  }
}

/** After attendees are added or removed on a planned Google Meet meeting: put the new guest list on the event (sendUpdates=none, no mail). Never throws; `platform_error` says when it failed. */
export async function pushAttendees(actor: User, meetingId: string, f?: Fetch): Promise<boolean> {
  const [row] = await db.select({ m: meetings }).from(meetings).where(eq(meetings.id, meetingId));
  if (!row || row.m.status !== "scheduled" || row.m.platform !== "google_meet" || row.m.platformStatus !== "ready" || !row.m.externalEventId) return true;
  try {
    const ctx = await eventCtx(actor, row.m.platformCreatedBy);
    const emails = (await attendeeEmails(meetingId)).filter((e) => e !== ctx.email && e !== actor.email);
    const r = await PLATFORMS.google_meet.syncAttendees!(ctx, { externalEventId: row.m.externalEventId, platformMeetingId: row.m.platformMeetingId, notify: false }, emails, f);
    if (!r.ok) {
      await note(meetingId, r.message);
      return false;
    }
    if (row.m.platformError) await note(meetingId, null);
    return true;
  } catch {
    await note(meetingId, "The guest list couldn't be updated on the calendar event.");
    return false;
  }
}

/** "Send invitation": (re)sends the invitation email for a planned Google Meet meeting to every attendee, from the organiser's own Gmail. */
export async function sendInvitation(actor: User, meetingId: string, f?: Fetch): Promise<{ sent: number }> {
  await requireMeeting(actor, meetingId, "edit");
  const [row] = await db.select({ m: meetings, title: pages.title }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(eq(meetings.id, meetingId));
  if (!row || row.m.status !== "scheduled" || row.m.platform !== "google_meet" || row.m.platformStatus !== "ready" || !row.m.externalEventId) throw new MeetingError("CONFLICT", "Only a planned Google Meet meeting can be sent as an invitation.");
  const ctx = await eventCtx(actor, row.m.platformCreatedBy);
  const to = (await attendeeEmails(meetingId)).filter((e) => e !== actor.email && e !== ctx.email);
  if (!to.length) throw new MeetingError("CONFLICT", "Add attendees with an email address first.");
  const { timeZone } = await workspaceMeta(actor.workspaceId);
  const endsAt = row.m.scheduledEnd ?? new Date(row.m.heldAt.getTime() + 60 * 60_000);
  const r = await PLATFORMS.google_meet.sendInvite!(ctx, { externalEventId: row.m.externalEventId, platformMeetingId: row.m.platformMeetingId, notify: true }, { title: row.title || "Meeting", startsAt: row.m.heldAt, endsAt, timeZone: row.m.timeZone || timeZone, attendeeEmails: to, notify: true, pbsUrl: pbsUrl(meetingId), agenda: row.m.agenda }, f);
  if (!r.ok) {
    await note(meetingId, r.message);
    throw new MeetingError("CONFLICT", r.message);
  }
  if (row.m.platformError) await note(meetingId, null);
  await meetingAudit(db, actor, meetingId, "invitation_sent", { count: to.length });
  return { sent: to.length };
}

/**
 * Looks at the provider event of the person's own planned Google Meet meetings that start soon (up to 10) and cancels
 * the meeting here when the event was deleted there or the organiser declined it. Returns the ids cancelled.
 * Throttled by the caller; one request per meeting.
 */
export async function pullEventStates(user: User, f?: Fetch, now = new Date()): Promise<string[]> {
  const { cancelMeeting } = await import("./service");
  const rows = await db
    .select({ id: meetings.id, ref: { externalEventId: meetings.externalEventId, platformMeetingId: meetings.platformMeetingId }, platform: meetings.platform, createdBy: meetings.platformCreatedBy })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(eq(meetings.ownerUserId, user.id), isNull(pages.deletedAt), eq(meetings.status, "scheduled"), eq(meetings.platform, "google_meet"), isNotNull(meetings.externalEventId), between(meetings.heldAt, new Date(now.getTime() - 2 * 3600_000), new Date(now.getTime() + 48 * 3600_000))))
    .orderBy(asc(meetings.heldAt))
    .limit(10);
  const cancelled: string[] = [];
  for (const r of rows) {
    const adapter = PLATFORMS[r.platform as PlatformId];
    const s = await adapter.eventState?.(await eventCtx(user, r.createdBy), r.ref, f).catch(() => null);
    if (s?.ok && (s.state === "cancelled" || s.state === "declined")) {
      await cancelMeeting(user, r.id, { fromCalendar: true }).catch(() => undefined);
      await meetingAudit(db, user, r.id, "cancelled_by_calendar", { state: s.state });
      cancelled.push(r.id);
    }
  }
  return cancelled;
}

export type RecordPrompt = { id: string; title: string; startsAt: string };

/**
 * MT-18: planned meetings the person owns that start within the next minute or began in the last 10 minutes and are
 * still not recorded. In-app only; the prompt only links to the page where Begin recording asks for consent as usual.
 */
export async function dueRecordPrompts(user: User, now = new Date(), opts: { onlyAuto?: boolean } = {}): Promise<RecordPrompt[]> {
  const rows = await db
    .select({ id: meetings.id, title: pages.title, heldAt: meetings.heldAt })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(eq(meetings.ownerUserId, user.id), isNull(pages.deletedAt), eq(meetings.status, "scheduled"), ...(opts.onlyAuto ? [sql`${meetings.options}->>'autoTranscribe' = 'true'`] : []), between(meetings.heldAt, new Date(now.getTime() - 10 * 60_000), new Date(now.getTime() + 60_000))))
    .orderBy(asc(meetings.heldAt))
    .limit(3);
  return rows.filter(() => user.role !== "guest").map((r) => ({ id: r.id, title: r.title || "Meeting", startsAt: r.heldAt.toISOString() }));
}

export type AutoItem = { id: string; title: string; startsAt: string; mode: "online" | "in_person"; /** Start the microphone now, with no click. */ start: boolean };

/**
 * "Transcribe automatically" meetings the person owns that are still planned, from 10 minutes ahead (for the microphone
 * notice) to their planned end. The owner's open tab starts the microphone itself when `start` is true (see autoStartDue).
 */
export async function dueAutoStarts(user: User, now = new Date()): Promise<AutoItem[]> {
  if (user.role === "guest") return [];
  const rows = await db
    .select({ m: meetings, title: pages.title })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(eq(meetings.ownerUserId, user.id), isNull(pages.deletedAt), eq(meetings.status, "scheduled"), sql`${meetings.options}->>'autoTranscribe' = 'true'`, between(meetings.heldAt, new Date(now.getTime() - 3 * 3600_000), new Date(now.getTime() + MIC_NOTICE_LEAD_MS))))
    .orderBy(asc(meetings.heldAt))
    .limit(3);
  const { settings } = await workspaceMeta(user.workspaceId);
  return rows.map(({ m, title }) => ({ id: m.id, title: title || "Meeting", startsAt: m.heldAt.toISOString(), mode: m.mode === "in_person" ? "in_person" : "online", start: autoStartDue(now, m, settings) }));
}
