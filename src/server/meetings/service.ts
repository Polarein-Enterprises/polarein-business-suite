/*
 * 7.3 Meetings service: starting, recording, transcript, notes, details, attendees, list and search.
 * Every function takes the acting person and checks access first (core.ts requireMeeting). No "server-only",
 * so the collab process (gateway, worker) and the db tests load it. Never logs audio or transcript text.
 */
import { keepHiddenUnder } from "../hidden-props";
import { filesOfDeleted } from "../file-rows";
import { bodyShown } from "../../lib/meetings/access";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { blocksPlainText, keepBlocks, removeBlocks, type NoteBlock } from "../../lib/meetings/enhance";
import { liveTranscriptOn } from "../../lib/meetings/capture-rules";
import { consentFor, effectiveProvider, NO_PROVIDER, type SttProviderId } from "../../lib/meetings/settings";
import { BLANK_SNAPSHOT, titleFromPattern } from "../../lib/meetings/templates";
import { delayMetrics, echoIds, labelFor, mergeGaps, recordedMs, splitLong, wordCount, type Seg } from "../../lib/meetings/transcript";
import { db, schema } from "../db";
import { withoutOutsideMentions } from "../outsiders";
import { rehome } from "../page-tree";
import { MEETING_CONTEXT_TYPES, MEETING_STATUSES, type RecordingChannel, type TemplateSnapshot } from "../db/schema";
import { PLATFORM_IDS } from "../../lib/integrations";
import { notetakerView, readNt } from "../../lib/meetings/notetaker";
import { occurrenceStarts, optionsSchema, recurrenceSchema } from "../../lib/meetings/options";
import { zonedToUtc } from "../../lib/reminders";
import { attachLink } from "./link";
import { configuredProviders } from "./providers";
import {
  ensureDir,
  enqueue,
  MeetingError,
  meetingAudit,
  notify,
  pageLevel,
  recordingDir,
  requireMeeting,
  guestRowSql, shareHolderSql,
  storageKey,
  storagePath,
  visibilityOf,
  visibleSql,
  workspaceMeta,
  type Q,
  type User,
} from "./core";
import { accessSchema, contextSchema, moveMeetingContext, resolveContext, type ResolvedContext } from "./context";
import { ensureStarterTemplates } from "./templates";

const { meetings, meetingAttendees, meetingNotes, meetingTemplates, recordings, recordingChunks, recordingGaps, transcripts, transcriptSegments, pages, users, meetingSummaries, meetingJobs } = schema;

const uuid = z.uuid();
const LANG = z.enum(["en", "hi", "hinglish"]);
const attendeeInput = z.union([z.object({ userId: z.uuid() }), z.object({ name: z.string().trim().min(1, "Give the outside attendee a name.").max(80), email: z.email().max(200).nullable().optional() })]);
export type AttendeeInput = z.infer<typeof attendeeInput>;

/** Active admins/owners/members (not guests) of the workspace among `ids`. */
async function activeMembers(user: User, ids: string[]) {
  if (!ids.length) return [];
  return db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), ne(users.role, "guest"), inArray(users.id, ids)));
}

async function checkLinkedPage(user: User, pageId: string | null | undefined) {
  if (!pageId) return null;
  const p = await pageLevel(user, uuid.parse(pageId));
  if (!p?.level || p.deleted || p.kind === "meeting") throw new MeetingError("VALIDATION", "Pick a page you can open.");
  return p;
}

/* Start ------------------------------------------------------------------------------------------------------ */

export const startSchema = z.object({
  templateId: z.uuid().nullable().optional(),
  title: z.string().trim().max(200).optional(),
  mode: z.enum(["in_person", "online", "notes_only"]),
  /** Left out: the type's language, else the workspace default (Hindi and English mixed = the speech service detects it). */
  language: LANG.optional(),
  attendees: z.array(attendeeInput).max(50, "A meeting has at most 50 attendees.").default([]),
  linkedPageId: z.uuid().nullable().optional(),
  /** Where the meeting lives; without it a linkedPageId makes a page context, else personal. */
  context: contextSchema.optional(),
  contextAccess: accessSchema.optional(),
  /** Video platform to create a join link on when the meeting is saved (Jitsi, Google Meet, Zoom, Teams). */
  platform: z.enum(PLATFORM_IDS).nullable().optional(),
  /** "Other link": the pasted https address. */
  customUrl: z.string().trim().max(1000).optional(),
  options: optionsSchema.optional(),
  consent: z.literal(true, { error: "Tick the box to confirm everyone knows the meeting is recorded." }),
  clientInfo: z.record(z.string(), z.unknown()).optional(),
});

/** No type sent (the Schedule dialog has none): the workspace's most used type, else blank, so notes and summaries still work. */
async function defaultTemplate(user: User) {
  const [t] = await db.select().from(meetingTemplates).where(and(eq(meetingTemplates.workspaceId, user.workspaceId), isNull(meetingTemplates.deletedAt))).orderBy(desc(meetingTemplates.useCount), asc(meetingTemplates.position)).limit(1);
  return t ?? null;
}

async function templateFor(user: User, templateId: string | null | undefined, q: Q = db) {
  if (!templateId) return null;
  const [t] = await q.select().from(meetingTemplates).where(and(eq(meetingTemplates.id, templateId), eq(meetingTemplates.workspaceId, user.workspaceId), isNull(meetingTemplates.deletedAt)));
  if (!t) throw new MeetingError("VALIDATION", "This template was removed. Pick another type.");
  return t;
}

/** The speech service for new meetings, or a LIMIT error with the spec's message. */
export async function providerFor(workspaceId: string): Promise<SttProviderId> {
  const { settings } = await workspaceMeta(workspaceId);
  const p = effectiveProvider(settings, await configuredProviders(workspaceId));
  if (!p) throw new MeetingError("LIMIT", NO_PROVIDER);
  return p;
}

/**
 * Starts a meeting (spec Starting, logic 4-9): one transaction makes the page, the meeting, attendees (owner first,
 * "us" on online calls), the owner's notepad and, unless notes only, the recording and transcript.
 */
export async function startMeeting(user: User, raw: unknown, opts: { upload?: { sourceName: string; declaredBytes: number; heldAt: Date; mode: "upload" | "phone_call"; phoneNumber?: string | null } } = {}) {
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", "Guests can't start meetings.");
  const input = startSchema.parse(raw);
  const notesOnly = input.mode === "notes_only" && !opts.upload;
  const { settings, timeZone } = await workspaceMeta(user.workspaceId);
  const provider = notesOnly ? null : await providerFor(user.workspaceId);
  const ctx = await resolveContext(user, input.context ?? (input.linkedPageId ? { type: "page", id: input.linkedPageId } : undefined), input.contextAccess);
  const linked = await checkLinkedPage(user, ctx.linkedPageId);
  const template = input.templateId === undefined ? await defaultTemplate(user) : await templateFor(user, input.templateId);
  const language = input.language ?? template?.defaultLanguage ?? settings.defaultLanguage;
  const snapshot: TemplateSnapshot = template ? { name: template.name, sections: template.sections, summaryInstructions: template.summaryInstructions, iconEmoji: template.iconEmoji } : BLANK_SNAPSHOT;
  const memberIds = input.attendees.flatMap((a) => ("userId" in a ? [a.userId] : []));
  const members = await activeMembers(user, [...new Set([...memberIds, ...(template?.defaultAttendeeIds ?? [])])].filter((id) => id !== user.id));
  const outsiders = input.attendees.flatMap((a) => ("name" in a ? [a] : []));
  const now = new Date();
  const heldAt = opts.upload?.heldAt ?? now;
  if (heldAt.getTime() > now.getTime() + 60_000) throw new MeetingError("VALIDATION", "The date held can't be in the future.");
  const mode = opts.upload ? opts.upload.mode : input.mode;
  const title = input.title?.trim() || titleFromPattern(template?.titlePattern ?? "{template}, {date}", { template: snapshot.name ?? "Meeting", project: linked?.restricted ? "" : linked?.title, at: heldAt, timeZone });

  const out = await db.transaction(async (tx) => {
    if (!notesOnly && !opts.upload) {
      // One live recording per person (spec logic 4). The lock serialises two Starts from the same person.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`meeting-start:${user.id}`}))`);
      const [busy] = await tx.select({ id: meetings.id }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(and(eq(meetings.ownerUserId, user.id), inArray(meetings.status, ["recording", "paused"]), isNull(pages.deletedAt)));
      if (busy) throw new MeetingError("CONFLICT", "You are already recording a meeting. Stop it first.");
    }
    const [page] = await tx
      .insert(pages)
      .values({ workspaceId: user.workspaceId, teamspaceId: ctx.pageTeamspaceId, ownerId: user.id, parentId: null, title, iconEmoji: snapshot.iconEmoji ?? null, kind: "meeting", position: generateKeyBetween(null, null), createdBy: user.id, lastEditedBy: user.id, lastEditedAt: now })
      .returning({ id: pages.id });
    const status = notesOnly ? "not_recorded" : opts.upload ? "processing" : "recording";
    await tx.insert(meetings).values({
      id: page.id,
      workspaceId: user.workspaceId,
      templateId: template?.id ?? null,
      templateSnapshot: snapshot,
      mode,
      language,
      status,
      ownerUserId: user.id,
      linkedPageId: ctx.linkedPageId,
      contextType: ctx.contextType,
      contextId: ctx.contextId,
      contextAccess: ctx.contextAccess,
      teamspaceId: ctx.teamspaceId,
      heldAt,
      startedAt: notesOnly ? null : now,
      lastHeartbeatAt: notesOnly ? null : now,
      phoneNumber: opts.upload?.phoneNumber ?? null,
      options: input.options ?? {},
      consentAckBy: user.id,
      consentAckAt: now,
      consentVersion: settings.consentVersion,
      consentText: opts.upload ? "I may upload this, and the people in it know it was recorded." : consentFor(settings),
    });
    await tx.insert(meetingAttendees).values([
      { meetingId: page.id, userId: user.id, displayName: user.name.slice(0, 80) || "Me", speakerLabel: mode === "online" ? "us" : null, addedBy: user.id },
      ...members.map((m) => ({ meetingId: page.id, userId: m.id, displayName: m.name.slice(0, 80), addedBy: user.id })),
      ...outsiders.map((o) => ({ meetingId: page.id, displayName: o.name, email: o.email ?? null, isExternal: true, addedBy: user.id })),
    ]);
    await tx.insert(meetingNotes).values({ meetingId: page.id, userId: user.id, content: [] });
    const recordingId = notesOnly ? null : await openRecording(tx, page.id, { mode, language, provider: provider!, now, clientInfo: input.clientInfo, upload: opts.upload });
    if (template) await tx.update(meetingTemplates).set({ useCount: sql`${meetingTemplates.useCount} + 1`, lastUsedAt: now }).where(eq(meetingTemplates.id, template.id));
    await notify(tx, { workspaceId: user.workspaceId, userIds: members.map((m) => m.id), actorId: user.id, meetingId: page.id, sourceId: `meeting-invite:${page.id}`, subject: (t) => t("addedYou", { title }), invite: true });
    await meetingAudit(tx, user, page.id, "created", { context: ctx.contextType, status });
    return { meetingId: page.id, recordingId };
  });
  // In person is just a recording on this device: no video link, whatever platform was sent.
  const link = input.platform && input.mode !== "in_person" && !opts.upload ? await attachLink(user, out.meetingId, input.platform, undefined, { customUrl: input.customUrl }) : null;
  // Start now with a video link: the notetaker knocks in at once (same claim as the scheduler, so never two bots). The browser
  // already records the mic, so the bot is presence only (enterCall sets capture=false for a meeting that is not "scheduled").
  if (link?.ok && mode === "online" && !notesOnly) {
    await import("./notetaker").then((n) => n.sendNow(out.meetingId, user.workspaceId)).catch((e) => console.error("[notetaker] start-now", e instanceof Error ? e.message : e));
  }
  return { ...out, link: link && (link.ok ? { ok: true as const, joinUrl: link.joinUrl } : { ok: false as const, message: link.message }) };
}

/** The recording and its transcript for a meeting that starts capturing now (live) or was uploaded. */
export async function openRecording(tx: Q, meetingId: string, o: { mode: string; language: MeetingLanguageT; provider: SttProviderId; now: Date; clientInfo?: Record<string, unknown>; upload?: { sourceName: string; declaredBytes: number }; /** The Polarein Notetaker bot captures: no audio pieces here (the bot service keeps its own), so no channels to finalize or repair. */ bot?: boolean }) {
  const kind = o.upload ? "upload" : o.mode === "online" ? "live_tab_and_mic" : "live_mic";
  const channels: RecordingChannel[] = o.bot ? [] : o.upload ? ["upload"] : o.mode === "online" ? ["mic", "tab"] : ["mic"];
  const [rec] = await tx
    .insert(recordings)
    .values({ meetingId, kind, status: "open", channels, sourceName: o.upload?.sourceName ?? null, declaredBytes: o.upload?.declaredBytes ?? null, clientInfo: o.clientInfo ?? {}, startedAt: o.now })
    .returning({ id: recordings.id });
  const t = { provider: o.provider, language: o.language, status: o.upload ? ("finalizing" as const) : ("live" as const) };
  // A transcript can be left from a try that recorded nothing (see stopMeeting): it is used again.
  await tx.insert(transcripts).values({ meetingId, ...t }).onConflictDoUpdate({ target: transcripts.meetingId, set: { ...t, error: null } });
  return rec.id;
}
type MeetingLanguageT = (typeof meetings.$inferInsert)["language"];

/* Details and attendees -------------------------------------------------------------------------------------- */

export const detailsSchema = z.object({
  title: z.string().max(400).optional(),
  templateId: z.uuid().nullable().optional(),
  switchSections: z.boolean().optional(),
  language: LANG.optional(),
  linkedPageId: z.uuid().nullable().optional(),
  heldAt: z.coerce.date().optional(),
  scheduledEnd: z.coerce.date().nullable().optional(),
  timeZone: z.string().trim().max(60).nullable().optional(),
  agenda: z.string().max(5000).nullable().optional(),
  location: z.string().trim().max(300).nullable().optional(),
});

export async function updateMeetingDetails(user: User, meetingId: string, raw: unknown) {
  const a = await requireMeeting(user, meetingId, "edit");
  const p = detailsSchema.parse(raw);
  const set: Partial<typeof meetings.$inferInsert> = { updatedAt: new Date() };
  if (p.language) {
    if (!a.isOwner) throw new MeetingError("FORBIDDEN", "Only the person recording can change the language.");
    set.language = p.language;
  }
  const m0 = a.meeting;
  if (p.linkedPageId !== undefined && p.linkedPageId !== m0.linkedPageId) {
    if (m0.contextType === "personal" || m0.contextType === "page" || m0.contextType === "client") {
      // The project or client link is the meeting's context: changing it is a move (owner only, audited).
      await moveMeetingContext(user, meetingId, { context: p.linkedPageId ? { type: m0.contextType === "client" ? "client" : "page", id: p.linkedPageId } : { type: "personal" } });
    } else set.linkedPageId = (await checkLinkedPage(user, p.linkedPageId)) ? p.linkedPageId : null;
  }
  // A planned meeting moves forward in time (Reschedule); one that happened cannot have been held tomorrow.
  if (p.heldAt && m0.status !== "scheduled" && p.heldAt.getTime() > Date.now() + 60_000) throw new MeetingError("VALIDATION", "The date held can't be in the future.");
  if (p.heldAt) set.heldAt = p.heldAt;
  if (p.scheduledEnd !== undefined) set.scheduledEnd = p.scheduledEnd;
  if (p.timeZone !== undefined) set.timeZone = p.timeZone || null;
  if (p.agenda !== undefined) set.agenda = p.agenda?.trim() || null;
  if (p.location !== undefined) set.location = p.location || null;
  if (set.scheduledEnd && set.scheduledEnd <= (set.heldAt ?? m0.heldAt)) throw new MeetingError("VALIDATION", "The end must be after the start.");
  if (!set.scheduledEnd && p.heldAt && m0.scheduledEnd && m0.scheduledEnd <= p.heldAt) throw new MeetingError("VALIDATION", "The start must be before the end.");
  if (p.templateId !== undefined) {
    const t = await templateFor(user, p.templateId);
    set.templateId = t?.id ?? null;
    if (p.switchSections) set.templateSnapshot = t ? { name: t.name, sections: t.sections, summaryInstructions: t.summaryInstructions, iconEmoji: t.iconEmoji } : BLANK_SNAPSHOT;
    else set.templateSnapshot = { ...a.meeting.templateSnapshot, name: t?.name ?? "Blank" };
  }
  await db.transaction(async (tx) => {
    await tx.update(meetings).set(set).where(eq(meetings.id, meetingId));
    if (p.title !== undefined) await tx.update(pages).set({ title: p.title.trim().slice(0, 200), updatedAt: new Date(), lastEditedAt: new Date(), lastEditedBy: user.id }).where(eq(pages.id, meetingId));
    if (p.language) await tx.update(transcripts).set({ language: p.language, updatedAt: new Date() }).where(eq(transcripts.meetingId, meetingId));
    if (p.heldAt && m0.status === "scheduled" && p.heldAt.getTime() !== m0.heldAt.getTime()) {
      const people = await tx.select({ id: meetingAttendees.userId }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId));
      await notify(tx, { workspaceId: user.workspaceId, userIds: people.flatMap((x) => (x.id ? [x.id] : [])), actorId: user.id, meetingId, sourceId: `meeting-moved:${meetingId}:${p.heldAt.toISOString()}`, subject: (t) => t("timeChanged", { title: a.title }) });
    }
    await meetingAudit(tx, user, meetingId, "updated", { fields: Object.keys(p) });
  });
  void import("../analytics").then((x) => x.recordEdit(user.id, meetingId)).catch(() => undefined);
  // A planned meeting's calendar event follows its title and time (sendUpdates=none: nobody is emailed).
  const moved = (p.heldAt && p.heldAt.getTime() !== m0.heldAt.getTime()) || (p.scheduledEnd !== undefined && (p.scheduledEnd?.getTime() ?? null) !== (m0.scheduledEnd?.getTime() ?? null)) || (p.title !== undefined && p.title.trim() !== a.title);
  if (m0.status === "scheduled" && moved) await (await import("./calendar")).pushProviderChange(user, meetingId, "update");
}

/** Replaces the attendee list, keeping each person's speaker label; new members get an inbox alert. */
export async function setMeetingAttendees(user: User, meetingId: string, raw: unknown) {
  const a = await requireMeeting(user, meetingId, "edit");
  const list = z.array(attendeeInput).max(50, "A meeting has at most 50 attendees.").parse(raw);
  const ids = [...new Set(list.flatMap((x) => ("userId" in x ? [x.userId] : [])))];
  const members = await activeMembers(user, ids.filter((i) => i !== a.meeting.ownerUserId));
  const outsiders = list.flatMap((x) => ("name" in x ? [x] : []));
  const before = await db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId));
  const added = members.filter((m) => !before.some((b) => b.userId === m.id));
  await db.transaction(async (tx) => {
    // The owner always stays. Members keep their rows (and speaker labels); outsiders are matched by name.
    const keepIds = new Set([a.meeting.ownerUserId, ...members.map((m) => m.id)]);
    const keepOutsiders = new Set(outsiders.map((o) => o.name.toLowerCase()));
    const drop = before.filter((b) => !b.guestUserId && (b.userId ? !keepIds.has(b.userId) : !keepOutsiders.has(b.displayName.toLowerCase())));
    if (drop.length) await tx.delete(meetingAttendees).where(inArray(meetingAttendees.id, drop.map((d) => d.id)));
    const fresh = [
      // Only the owner adds people with edit rights; an editor's additions are Viewers (as in addAttendees).
      ...added.map((m) => ({ meetingId, userId: m.id, displayName: m.name.slice(0, 80), addedBy: user.id, ...(a.isOwner ? {} : { role: "viewer" as const }) })),
      ...outsiders.filter((o) => !before.some((b) => !b.userId && b.displayName.toLowerCase() === o.name.toLowerCase())).map((o) => ({ meetingId, displayName: o.name, email: o.email ?? null, isExternal: true, addedBy: user.id })),
    ];
    if (fresh.length) await tx.insert(meetingAttendees).values(fresh);
    await notify(tx, { workspaceId: user.workspaceId, userIds: added.map((m) => m.id), actorId: user.id, meetingId, sourceId: `meeting-invite:${meetingId}`, subject: (t) => t("addedYou", { title: a.title }), invite: true });
  });
  await (await import("./calendar")).pushAttendees(user, meetingId);
}

/** "Who is this?": the attendee now owns the speaker label (any previous owner of it lets go). attendeeId null clears it. */
export async function assignSpeaker(user: User, meetingId: string, speakerLabel: string, attendeeId: string | null) {
  await requireMeeting(user, meetingId, "edit");
  const label = z.string().trim().min(1).max(40).parse(speakerLabel);
  await db.transaction(async (tx) => {
    await tx.update(meetingAttendees).set({ speakerLabel: null, updatedAt: new Date() }).where(and(eq(meetingAttendees.meetingId, meetingId), eq(meetingAttendees.speakerLabel, label)));
    if (attendeeId) {
      const r = await tx.update(meetingAttendees).set({ speakerLabel: label, updatedAt: new Date() }).where(and(eq(meetingAttendees.id, uuid.parse(attendeeId)), eq(meetingAttendees.meetingId, meetingId))).returning({ id: meetingAttendees.id });
      if (!r.length) throw new MeetingError("NOT_FOUND", "That attendee isn't in this meeting.");
    }
  });
}

/** "Who is this?" for someone who isn't on the list: the attendee with that name (else a new outside one) owns the label. */
export async function assignSpeakerByName(user: User, meetingId: string, speakerLabel: string, rawName: string) {
  await requireMeeting(user, meetingId, "edit");
  const label = z.string().trim().min(1).max(40).parse(speakerLabel);
  const name = z.string().trim().min(1, "Type a name.").max(80).parse(rawName);
  await db.transaction(async (tx) => {
    const people = await tx.select({ id: meetingAttendees.id, name: meetingAttendees.displayName }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId));
    const hit = people.find((p) => p.name.trim().toLowerCase() === name.toLowerCase());
    await tx.update(meetingAttendees).set({ speakerLabel: null, updatedAt: new Date() }).where(and(eq(meetingAttendees.meetingId, meetingId), eq(meetingAttendees.speakerLabel, label)));
    if (hit) await tx.update(meetingAttendees).set({ speakerLabel: label, updatedAt: new Date() }).where(eq(meetingAttendees.id, hit.id));
    else await tx.insert(meetingAttendees).values({ meetingId, displayName: name, isExternal: true, speakerLabel: label, invitedVia: "none", addedBy: user.id });
  });
}

/* Scheduled meetings (plan phase A): planned before they are held, no consent or recording until started ---------- */

export const scheduleSchema = z.object({
  title: z.string().trim().max(200).optional(),
  templateId: z.uuid().nullable().optional(),
  mode: z.enum(["in_person", "online"]).optional(),
  language: LANG.optional(),
  attendees: z.array(attendeeInput).max(50, "A meeting has at most 50 attendees.").default([]),
  context: contextSchema.optional(),
  contextAccess: accessSchema.optional(),
  platform: z.enum(PLATFORM_IDS).nullable().optional(),
  customUrl: z.string().trim().max(1000).optional(),
  options: optionsSchema.optional(),
  /** Repeat: PBS makes each occurrence its own planned meeting (and provider meeting). */
  recurrence: recurrenceSchema.optional(),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date().nullable().optional(),
  timeZone: z.string().trim().max(60).optional(),
  agenda: z.string().max(5000).optional(),
  location: z.string().trim().max(300).optional(),
});

/** Plans a meeting: a page, a `scheduled` meeting, attendees (in-app alert for members, nothing sent outside). */
export async function scheduleMeeting(user: User, raw: unknown) {
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", "Guests can't schedule meetings.");
  const input = scheduleSchema.parse(raw);
  if (!input.recurrence) return scheduleOne(user, input);
  if (input.endsAt && input.endsAt <= input.startsAt) throw new MeetingError("VALIDATION", "The end must be after the start.");
  const { timeZone } = await workspaceMeta(user.workspaceId);
  const tz = input.timeZone || timeZone;
  const starts = occurrenceStarts(input.startsAt, tz, input.recurrence, (d, t, z) => zonedToUtc(`${d}T${t}`, z));
  const ms = (input.endsAt ?? new Date(input.startsAt.getTime() + 3600_000)).getTime() - input.startsAt.getTime();
  const seriesId = newId();
  const made: Awaited<ReturnType<typeof scheduleOne>>[] = [];
  for (const at of starts) made.push(await scheduleOne(user, { ...input, recurrence: undefined, startsAt: at, endsAt: new Date(at.getTime() + ms), options: { ...input.options, seriesId } }));
  const bad = made.find((m) => m.link && !m.link.ok);
  return { meetingId: made[0].meetingId, link: bad?.link ?? made[0].link, series: made.map((m) => m.meetingId) };
}

async function scheduleOne(user: User, input: z.infer<typeof scheduleSchema>) {
  if (input.endsAt && input.endsAt <= input.startsAt) throw new MeetingError("VALIDATION", "The end must be after the start.");
  const { settings, timeZone } = await workspaceMeta(user.workspaceId);
  const ctx = await resolveContext(user, input.context, input.contextAccess);
  const linked = await checkLinkedPage(user, ctx.linkedPageId);
  const template = input.templateId === undefined ? await defaultTemplate(user) : await templateFor(user, input.templateId);
  const language = input.language ?? template?.defaultLanguage ?? settings.defaultLanguage;
  const snapshot: TemplateSnapshot = template ? { name: template.name, sections: template.sections, summaryInstructions: template.summaryInstructions, iconEmoji: template.iconEmoji } : BLANK_SNAPSHOT;
  const members = await activeMembers(user, [...new Set([...input.attendees.flatMap((a) => ("userId" in a ? [a.userId] : [])), ...(template?.defaultAttendeeIds ?? [])])].filter((id) => id !== user.id));
  const outsiders = input.attendees.flatMap((a) => ("name" in a ? [a] : []));
  const now = new Date();
  const title = input.title?.trim() || titleFromPattern(template?.titlePattern ?? "{template}, {date}", { template: snapshot.name ?? "Meeting", project: linked?.restricted ? "" : linked?.title, at: input.startsAt, timeZone });
  const out = await db.transaction(async (tx) => {
    const [page] = await tx
      .insert(pages)
      .values({ workspaceId: user.workspaceId, teamspaceId: ctx.pageTeamspaceId, ownerId: user.id, parentId: null, title, iconEmoji: snapshot.iconEmoji ?? null, kind: "meeting", position: generateKeyBetween(null, null), createdBy: user.id, lastEditedBy: user.id, lastEditedAt: now })
      .returning({ id: pages.id });
    await tx.insert(meetings).values({
      id: page.id,
      workspaceId: user.workspaceId,
      templateId: template?.id ?? null,
      templateSnapshot: snapshot,
      mode: input.mode ?? (input.platform ? "online" : "in_person"),
      language,
      status: "scheduled",
      ownerUserId: user.id,
      linkedPageId: ctx.linkedPageId,
      contextType: ctx.contextType,
      contextId: ctx.contextId,
      contextAccess: ctx.contextAccess,
      teamspaceId: ctx.teamspaceId,
      heldAt: input.startsAt,
      scheduledEnd: input.endsAt ?? null,
      timeZone: input.timeZone || timeZone,
      agenda: input.agenda?.trim() || null,
      location: input.location || null,
      options: input.options ?? {},
    });
    await tx.insert(meetingAttendees).values([
      { meetingId: page.id, userId: user.id, displayName: user.name.slice(0, 80) || "Me", role: "host" as const, rsvp: "accepted" as const, addedBy: user.id },
      ...members.map((m) => ({ meetingId: page.id, userId: m.id, displayName: m.name.slice(0, 80), invitedAt: now, invitedVia: "in_app", addedBy: user.id })),
      ...outsiders.map((o) => ({ meetingId: page.id, displayName: o.name, email: o.email ?? null, isExternal: true, invitedVia: "none", addedBy: user.id })),
    ]);
    await tx.insert(meetingNotes).values({ meetingId: page.id, userId: user.id, content: [] });
    await notify(tx, { workspaceId: user.workspaceId, userIds: members.map((m) => m.id), actorId: user.id, meetingId: page.id, sourceId: `meeting-invite:${page.id}`, subject: (t) => t("invitedToMeeting", { title }), invite: true });
    await meetingAudit(tx, user, page.id, "scheduled", { context: ctx.contextType, startsAt: input.startsAt.toISOString() });
    return { meetingId: page.id };
  });
  const link = input.platform && input.mode !== "in_person" ? await attachLink(user, out.meetingId, input.platform, undefined, { customUrl: input.customUrl }) : null;
  return { ...out, link: link && (link.ok && !link.warning ? { ok: true as const } : { ok: false as const, message: link.ok ? link.warning! : link.message }) };
}

/** Cancels a planned meeting (owner only); attendees with accounts get an in-app note. The meeting stays in the list, struck through. */
export async function cancelMeeting(user: User, meetingId: string, opts: { fromCalendar?: boolean } = {}) {
  const a = await requireMeeting(user, meetingId, "full");
  if (a.meeting.status === "cancelled") return;
  if (a.meeting.status !== "scheduled") throw new MeetingError("CONFLICT", "Only a planned meeting can be cancelled.");
  await db.transaction(async (tx) => {
    await tx.update(meetings).set({ status: "cancelled", updatedAt: new Date() }).where(and(eq(meetings.id, meetingId), eq(meetings.status, "scheduled")));
    const people = await tx.select({ id: meetingAttendees.userId }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId));
    await notify(tx, { workspaceId: user.workspaceId, userIds: people.flatMap((x) => (x.id ? [x.id] : [])), actorId: user.id, meetingId, sourceId: `meeting-cancelled:${meetingId}`, subject: (t) => t("cancelled", { title: a.title }) });
    await meetingAudit(tx, user, meetingId, "cancelled");
  });
  // The provider's event goes too (unless it was the provider that cancelled); a failure is noted on the meeting, not thrown.
  if (!opts.fromCalendar) await (await import("./calendar")).pushProviderChange(user, meetingId, "cancel");
}

export const beginSchema = z.object({
  mode: z.enum(["in_person", "online", "notes_only"]),
  language: LANG.optional(),
  consent: z.literal(true, { error: "Tick the box to confirm everyone knows the meeting is recorded." }),
  clientInfo: z.record(z.string(), z.unknown()).optional(),
});

/** Start recording a planned meeting (owner only): consent is taken now, held_at becomes the real start. Notes only just marks it held. */
export async function beginScheduledMeeting(user: User, meetingId: string, raw: unknown) {
  const a = await requireMeeting(user, meetingId, "full");
  // Planned, or a meeting that ended without a recording ("Not recorded"): both start the same way.
  if (a.meeting.status !== "scheduled" && a.meeting.status !== "not_recorded") throw new MeetingError("CONFLICT", "This meeting can't be started any more.");
  const from = a.meeting.status;
  const input = beginSchema.parse(raw);
  const notesOnly = input.mode === "notes_only";
  const { settings } = await workspaceMeta(user.workspaceId);
  const provider = notesOnly ? null : await providerFor(user.workspaceId);
  const language = input.language ?? a.meeting.language;
  const now = new Date();
  return db.transaction(async (tx) => {
    if (!notesOnly) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`meeting-start:${user.id}`}))`);
      const [busy] = await tx.select({ id: meetings.id }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(and(eq(meetings.ownerUserId, user.id), inArray(meetings.status, ["recording", "paused"]), isNull(pages.deletedAt)));
      if (busy) throw new MeetingError("CONFLICT", "You are already recording a meeting. Stop it first.");
    }
    const moved = await tx
      .update(meetings)
      .set({ status: notesOnly ? "not_recorded" : "recording", mode: input.mode === "notes_only" ? "notes_only" : input.mode, language, heldAt: from === "scheduled" ? now : a.meeting.heldAt, startedAt: notesOnly ? a.meeting.startedAt : (a.meeting.startedAt ?? now), endedAt: null, lastHeartbeatAt: notesOnly ? null : now, consentAckBy: user.id, consentAckAt: now, consentVersion: settings.consentVersion, consentText: consentFor(settings), updatedAt: now })
      .where(and(eq(meetings.id, meetingId), eq(meetings.status, from)))
      .returning({ id: meetings.id });
    if (!moved.length) throw new MeetingError("CONFLICT", "This meeting can't be started any more.");
    // A silent device's recording that never received a piece is closed: its late pieces are refused (the device keeps
    // them and offers them as a file) instead of landing in a recording nothing will ever read.
    if (from === "not_recorded") await tx.update(recordings).set({ status: "failed", updatedAt: now }).where(and(eq(recordings.meetingId, meetingId), eq(recordings.status, "open")));
    const recordingId = notesOnly ? null : await openRecording(tx, meetingId, { mode: input.mode, language, provider: provider!, now, clientInfo: input.clientInfo });
    await meetingAudit(tx, user, meetingId, "began", { mode: input.mode });
    return { meetingId, recordingId };
  });
}

/* Pause, resume, stop, heartbeat ---------------------------------------------------------------------------- */

/** How long finalize waits for a device that still holds pieces. */
const PIECES_GRACE_MS = 30 * 60_000;

async function liveRecording(meetingId: string, q: Q = db) {
  const [r] = await q.select().from(recordings).where(and(eq(recordings.meetingId, meetingId), ne(recordings.kind, "upload"))).orderBy(desc(recordings.createdAt)).limit(1);
  return r ?? null;
}

export async function pauseMeeting(user: User, meetingId: string) {
  const a = await requireMeeting(user, meetingId, "full");
  if (a.meeting.status === "paused") return;
  if (a.meeting.status !== "recording") throw new MeetingError("CONFLICT", "This meeting isn't recording.");
  await db.transaction(async (tx) => {
    const rec = await liveRecording(meetingId, tx);
    if (!rec) throw new MeetingError("NOT_FOUND", "This meeting has no recording.");
    const now = new Date();
    const at = recordedMs(rec.startedAt, now, rec.pauses);
    await tx.update(recordings).set({ pauses: [...rec.pauses, { at_ms: at, wall_start: now.toISOString() }], updatedAt: now }).where(eq(recordings.id, rec.id));
    await tx.update(meetings).set({ status: "paused", updatedAt: now }).where(and(eq(meetings.id, meetingId), eq(meetings.status, "recording")));
  });
}

export async function resumeMeeting(user: User, meetingId: string) {
  const a = await requireMeeting(user, meetingId, "full");
  if (a.meeting.status === "recording") return;
  if (a.meeting.status !== "paused") throw new MeetingError("CONFLICT", "This meeting isn't paused.");
  await db.transaction(async (tx) => {
    const rec = await liveRecording(meetingId, tx);
    const now = new Date();
    if (rec) await tx.update(recordings).set({ pauses: rec.pauses.map((p) => (p.wall_end ? p : { ...p, wall_end: now.toISOString() })), updatedAt: now }).where(eq(recordings.id, rec.id));
    await tx.update(meetings).set({ status: "recording", lastHeartbeatAt: now, updatedAt: now }).where(and(eq(meetings.id, meetingId), eq(meetings.status, "paused")));
  });
}

export async function heartbeatMeeting(meetingId: string) {
  await db.update(meetings).set({ lastHeartbeatAt: new Date() }).where(and(eq(meetings.id, meetingId), inArray(meetings.status, ["recording", "paused"])));
}

/**
 * Stops a live meeting (spec Stop logic 1): processing, times, recording finalizing with its delete-after date,
 * transcript finalizing; then queues finalize, the summary and each notepad's enhance. A second Stop is a no-op.
 * `by` null: the stale check or the length limit. `pending`: the recording device still holds pieces (it went silent,
 * or its upload is slow), so finalize waits for them (PIECES_GRACE_MS, or until the device says it has sent all).
 */
export async function stopMeeting(by: User | null, meetingId: string, reason: "user" | "auto_stale" | "limit_reached" | "error" = "user", opts: { pending?: boolean } = {}) {
  if (by) await requireMeeting(by, meetingId, "full");
  // A Notetaker's lines since its last poll, saved while the meeting is still open. A failure here never blocks Stop.
  await (await import("./notetaker")).lastLines(meetingId).catch((e) => console.warn("[notetaker] last lines:", e instanceof Error ? e.message : e));
  const now = new Date();
  const stopped = await db.transaction(async (tx) => {
    const [m] = await tx.select().from(meetings).where(eq(meetings.id, meetingId)).for("update");
    if (!m || (m.status !== "recording" && m.status !== "paused")) return null;
    const rec = await liveRecording(meetingId, tx);
    const pauses = (rec?.pauses ?? []).map((p) => (p.wall_end ? p : { ...p, wall_end: now.toISOString() }));
    const ms = rec ? recordedMs(rec.startedAt, now, pauses) : 0;
    const { settings, timeZone } = await workspaceMeta(m.workspaceId, tx);
    const { deleteAfterDate } = await import("../../lib/meetings/access");
    // Nothing was captured (no safety-copy piece, no transcript line): "Not recorded", not a fake "ready". The join link stays.
    const [{ chunks }] = await tx.select({ chunks: sql<number>`count(*)::int` }).from(recordingChunks).innerJoin(recordings, eq(recordings.id, recordingChunks.recordingId)).where(eq(recordings.meetingId, meetingId));
    const [{ lines }] = await tx.select({ lines: sql<number>`count(*)::int` }).from(transcriptSegments).innerJoin(transcripts, eq(transcripts.id, transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, meetingId));
    // The Notetaker's sound arrives after the bot has left (notetaker.ts collect): finalize waits for it as for a slow device.
    const nt = readNt(m.options);
    const botAudio = Boolean(nt?.audio?.some((x) => !x.stored));
    if (!chunks && !lines && !opts.pending && !botAudio) {
      await tx.delete(recordings).where(eq(recordings.meetingId, meetingId));
      await tx.delete(transcripts).where(eq(transcripts.meetingId, meetingId));
      await tx.update(meetings).set({ status: "not_recorded", endedAt: now, recordedMs: ms, stoppedReason: reason, summaryStatus: "none", updatedAt: now }).where(eq(meetings.id, meetingId));
      return { m, empty: true };
    }
    // Silent device with nothing received yet: "Not recorded", but the recording stays open for what it may still hold.
    if (!chunks && !lines && !botAudio) {
      await tx.update(meetings).set({ status: "not_recorded", endedAt: now, recordedMs: ms, stoppedReason: reason, summaryStatus: "none", updatedAt: now }).where(eq(meetings.id, meetingId));
      return { m, empty: true };
    }
    // Left behind for more than a day (stuck before an update): transcribed, but no notes on the organisation's key unasked.
    const abandoned = reason === "auto_stale" && now.getTime() - (m.lastHeartbeatAt ?? rec?.startedAt ?? now).getTime() > 86_400_000;
    await tx.update(meetings).set({ status: "processing", endedAt: now, recordedMs: ms, stoppedReason: reason, summaryStatus: abandoned ? "none" : "queued", updatedAt: now }).where(eq(meetings.id, meetingId));
    if (rec) await tx.update(recordings).set({ status: "finalizing", endedAt: now, pauses, durationMs: ms, deleteAfter: deleteAfterDate(now, settings.audioRetentionDays, timeZone), updatedAt: now }).where(eq(recordings.id, rec.id));
    await tx.update(transcripts).set({ status: "finalizing", updatedAt: now }).where(eq(transcripts.meetingId, meetingId));
    if (rec) await enqueue(tx, "finalize", { recordingId: rec.id }, { dedupe: `finalize:${rec.id}`, runAt: new Date(now.getTime() + ((opts.pending && !nt?.capture) || botAudio ? PIECES_GRACE_MS : 4000)) });
    return { m, empty: false, abandoned };
  });
  if (!stopped) return { already: true };
  if (stopped.empty) return { already: false, notRecorded: true };
  if (!stopped.abandoned) await queueAfterTranscript(meetingId, "stop", by?.id ?? null);
  return { already: false, notRecorded: false };
}

/** After Stop or an upload's transcript: the summary (waits up to 60 s for repairs) and each notepad's enhance. */
export async function queueAfterTranscript(meetingId: string, trigger: "stop" | "upload", requestedBy: string | null) {
  const { requestSummary, queueEnhance } = await import("./summary");
  await requestSummary(null, meetingId, trigger, requestedBy).catch(() => undefined);
  const notes = await db.select({ userId: meetingNotes.userId }).from(meetingNotes).where(eq(meetingNotes.meetingId, meetingId));
  for (const n of notes) await queueEnhance(meetingId, n.userId).catch(() => undefined);
}

/* Audio chunks and gaps -------------------------------------------------------------------------------------- */

export const MAX_LIVE_CHUNK = 2 * 1024 * 1024;
export const MAX_UPLOAD_CHUNK = 64 * 1024 * 1024;
const EXT: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/aac": "aac", "audio/flac": "flac", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "audio/x-m4a": "m4a" };
export const extFor = (mime: string, fallback = "bin") => EXT[mime.split(";")[0].trim().toLowerCase()] ?? fallback;

/**
 * One piece of the safety copy or an upload (spec Recording logic 3). Idempotent: the same seq with the same hash
 * returns ok and changes nothing; a different hash for a stored seq is a CONFLICT.
 */
export async function uploadRecordingChunk(user: User, recordingId: string, input: { channel: string; seq: number; startMs: number; durationMs: number; mime: string; sha256: string; bytes: Uint8Array }) {
  const [rec] = await db.select().from(recordings).where(eq(recordings.id, uuid.parse(recordingId)));
  if (!rec) throw new MeetingError("NOT_FOUND", "This recording doesn't exist.");
  const a = await requireMeeting(user, rec.meetingId, "full");
  const channel = z.enum(["mic", "tab", "upload"]).parse(input.channel) as RecordingChannel;
  if (!rec.channels.includes(channel)) throw new MeetingError("VALIDATION", "This recording has no such channel.");
  if (rec.status !== "open" && !(rec.status === "finalizing" && rec.kind !== "upload")) throw new MeetingError("CONFLICT", "This recording is closed.");
  const seq = z.number().int().min(0).max(1_000_000).parse(input.seq);
  const max = rec.kind === "upload" ? MAX_UPLOAD_CHUNK : MAX_LIVE_CHUNK;
  if (input.bytes.byteLength > max || input.bytes.byteLength === 0) throw new MeetingError("VALIDATION", `A piece must be between 1 byte and ${max / 1024 / 1024} MB.`);
  const hash = createHash("sha256").update(input.bytes).digest("hex");
  if (hash !== input.sha256.toLowerCase()) throw new MeetingError("VALIDATION", "The piece arrived damaged (checksum mismatch). It will be sent again.");
  const [seen] = await db.select().from(recordingChunks).where(and(eq(recordingChunks.recordingId, rec.id), eq(recordingChunks.channel, channel), eq(recordingChunks.seq, seq)));
  if (seen) {
    if (seen.sha256 !== hash) throw new MeetingError("CONFLICT", "A different piece with this number was already received.");
    return { ok: true, sha256: hash, duplicate: true };
  }
  if (rec.kind === "upload" && rec.declaredBytes) {
    const [{ total }] = await db.select({ total: sql<number>`coalesce(sum(${recordingChunks.sizeBytes}), 0)::bigint` }).from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id));
    if (Number(total) + input.bytes.byteLength > rec.declaredBytes + 1024) throw new MeetingError("LIMIT", "The upload is larger than the file you picked.");
  }
  // Under the recording's row lock (finalize takes it too): either the piece is there before "ready", or it is refused
  // and the device keeps it.
  const inserted = await db.transaction(async (tx) => {
    const [now] = await tx.select({ status: recordings.status }).from(recordings).where(eq(recordings.id, rec.id)).for("update");
    if (now?.status !== "open" && !(now?.status === "finalizing" && rec.kind !== "upload")) throw new MeetingError("CONFLICT", "This recording is closed.");
    const dir = await ensureDir(path.join(recordingDir(a.meeting.workspaceId, rec.id), channel));
    const file = path.join(dir, String(seq).padStart(6, "0"));
    await writeFile(file, input.bytes);
    return tx
      .insert(recordingChunks)
      .values({ recordingId: rec.id, channel, seq, startMs: Math.max(0, Math.round(input.startMs)), durationMs: Math.max(0, Math.round(input.durationMs)), mime: input.mime.slice(0, 100), sizeBytes: input.bytes.byteLength, sha256: hash, storageKey: storageKey(file) })
      .onConflictDoNothing()
      .returning({ id: recordingChunks.id });
  });
  if (!inserted.length) return { ok: true, sha256: hash, duplicate: true };
  if (rec.kind !== "upload" && rec.status === "open" && a.meeting.status === "not_recorded") await reviveRecording(rec.id, rec.meetingId, a.meeting.workspaceId);
  await db.update(meetings).set({ lastHeartbeatAt: new Date() }).where(and(eq(meetings.id, rec.meetingId), inArray(meetings.status, ["recording", "paused"])));
  return { ok: true, sha256: hash, duplicate: false };
}

/** The first late piece of a recording that looked empty when its device went silent: the meeting is processed after all. */
async function reviveRecording(recordingId: string, meetingId: string, workspaceId: string) {
  const { settings, timeZone } = await workspaceMeta(workspaceId);
  const { deleteAfterDate } = await import("../../lib/meetings/access");
  const now = new Date();
  const revived = await db.transaction(async (tx) => {
    const moved = await tx.update(meetings).set({ status: "processing", summaryStatus: "queued", updatedAt: now }).where(and(eq(meetings.id, meetingId), eq(meetings.status, "not_recorded"))).returning({ id: meetings.id });
    if (!moved.length) return false;
    await tx.update(recordings).set({ status: "finalizing", endedAt: now, deleteAfter: deleteAfterDate(now, settings.audioRetentionDays, timeZone), updatedAt: now }).where(eq(recordings.id, recordingId));
    await tx.update(transcripts).set({ status: "finalizing", updatedAt: now }).where(eq(transcripts.meetingId, meetingId));
    await enqueue(tx, "finalize", { recordingId }, { dedupe: `finalize:${recordingId}`, runAt: new Date(now.getTime() + PIECES_GRACE_MS) });
    return true;
  });
  if (revived) await queueAfterTranscript(meetingId, "stop", null);
}

/**
 * "Recover recording" (MT-16): the browser has re-sent its saved pieces through the chunks route (idempotent per
 * channel and number); this closes the meeting if the closed tab left it live, so it goes on to finalize and
 * transcribe. Safe to repeat: a second call finds the meeting already closed and changes nothing.
 */
export async function recoverInterruptedMeeting(user: User, meetingId: string) {
  await requireMeeting(user, meetingId, "full");
  const rec = await liveRecording(uuid.parse(meetingId));
  if (!rec) throw new MeetingError("NOT_FOUND", "This meeting has no recording to recover.");
  const stopped = await stopMeeting(user, meetingId, "user");
  // Everything the device held is in: no more waiting.
  await db.update(meetingJobs).set({ runAt: new Date() }).where(and(eq(meetingJobs.dedupeKey, `finalize:${rec.id}`), eq(meetingJobs.status, "queued")));
  const [{ stored }] = await db.select({ stored: sql<number>`count(*)::int` }).from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id));
  return { stoppedNow: !stopped.already, stored };
}

/** The highest stored seq per channel, so an interrupted upload resumes from the first missing piece. */
export async function chunkProgress(user: User, recordingId: string) {
  const [rec] = await db.select().from(recordings).where(eq(recordings.id, uuid.parse(recordingId)));
  if (!rec) throw new MeetingError("NOT_FOUND", "This recording doesn't exist.");
  await requireMeeting(user, rec.meetingId, "full");
  const rows = await db.select({ channel: recordingChunks.channel, seq: recordingChunks.seq }).from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id));
  return { status: rec.status, seqs: rows };
}

export const GAP_REASONS = ["network", "mic_lost", "tab_ended", "browser_closed", "server_restart", "unknown"] as const;

/** A stretch not captured; merges with overlapping or touching gaps of the same channel. */
export async function reportCaptureGap(user: User | null, recordingId: string, input: { channel: string; startMs: number; endMs: number; reason: string }) {
  const [rec] = await db.select().from(recordings).where(eq(recordings.id, uuid.parse(recordingId)));
  if (!rec) throw new MeetingError("NOT_FOUND", "This recording doesn't exist.");
  if (user) await requireMeeting(user, rec.meetingId, "full");
  const channel = z.enum(["mic", "tab", "upload"]).parse(input.channel) as RecordingChannel;
  const reason = z.enum(GAP_REASONS).catch("unknown").parse(input.reason);
  const startMs = Math.max(0, Math.round(input.startMs));
  const endMs = Math.round(input.endMs);
  if (!(endMs > startMs)) throw new MeetingError("VALIDATION", "A gap must end after it starts.");
  await db.transaction(async (tx) => {
    const existing = await tx.select().from(recordingGaps).where(and(eq(recordingGaps.recordingId, rec.id), eq(recordingGaps.channel, channel), inArray(recordingGaps.status, ["open", "repairing"])));
    const m = mergeGaps(existing.map((g) => ({ startMs: g.startMs, endMs: g.endMs })), { startMs, endMs });
    const gone = m.absorbed.map((i) => existing[i].id);
    if (gone.length) await tx.delete(recordingGaps).where(inArray(recordingGaps.id, gone));
    await tx.insert(recordingGaps).values({ recordingId: rec.id, channel, startMs: m.startMs, endMs: m.endMs, reason });
  });
}

/* Uploads (MT-8) and phone calls (MT-22 import path) --------------------------------------------------------- */

export const UPLOAD_EXTS = ["mp3", "m4a", "wav", "ogg", "webm", "mp4", "mov", "aac", "flac"];
export const uploadSchema = startSchema.omit({ mode: true }).extend({
  sourceName: z.string().trim().min(1).max(255),
  sizeBytes: z.number().int().positive(),
  heldAt: z.coerce.date(),
  kind: z.enum(["upload", "phone_call"]).default("upload"),
  phoneNumber: z.string().trim().max(40).nullable().optional(),
});

export async function startRecordingUpload(user: User, raw: unknown) {
  const input = uploadSchema.parse(raw);
  const ext = input.sourceName.split(".").pop()?.toLowerCase() ?? "";
  if (!UPLOAD_EXTS.includes(ext)) throw new MeetingError("VALIDATION", "Upload an mp3, m4a, wav, ogg, webm, mp4, mov, aac or flac file.");
  const { settings } = await workspaceMeta(user.workspaceId);
  if (input.sizeBytes > settings.maxUploadMb * 1024 * 1024) throw new MeetingError("LIMIT", `This file is larger than the ${settings.maxUploadMb} MB limit.`);
  return startMeeting(
    user,
    { ...input, mode: "in_person" },
    { upload: { sourceName: input.sourceName, declaredBytes: input.sizeBytes, heldAt: input.heldAt, mode: input.kind, phoneNumber: input.phoneNumber } },
  );
}

/** All pieces are in: checks 0..last are present and queues transcription. "Try again" calls it again. */
export async function completeRecordingUpload(user: User, recordingId: string) {
  const [rec] = await db.select().from(recordings).where(eq(recordings.id, uuid.parse(recordingId)));
  if (!rec) throw new MeetingError("NOT_FOUND", "This upload doesn't exist.");
  await requireMeeting(user, rec.meetingId, "full");
  if (rec.kind !== "upload") return rec.status === "failed" ? retryRecording(user, rec) : undefined;
  const chunks = await db.select({ seq: recordingChunks.seq }).from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id)).orderBy(asc(recordingChunks.seq));
  if (rec.status === "open") {
    if (!chunks.length || chunks.some((c, i) => c.seq !== i)) throw new MeetingError("VALIDATION", "Some pieces of the file are missing. Pick the file again to resume.");
    await db.update(recordings).set({ status: "finalizing", updatedAt: new Date() }).where(eq(recordings.id, rec.id));
  } else if (rec.status !== "failed" && rec.status !== "finalizing") return;
  await db.update(meetings).set({ status: "processing", failureReason: null, updatedAt: new Date() }).where(eq(meetings.id, rec.meetingId));
  await db.update(recordings).set({ status: "finalizing" }).where(and(eq(recordings.id, rec.id), eq(recordings.status, "failed")));
  await enqueue(db, "transcribe_upload", { recordingId: rec.id }, { dedupe: `transcribe:${rec.id}` });
}

/** "Try again" for a live recording that couldn't be finished or transcribed: its pieces or joined audio are still here. */
async function retryRecording(user: User, rec: typeof recordings.$inferSelect) {
  const now = new Date();
  const [{ pieces }] = await db.select({ pieces: sql<number>`count(*)::int` }).from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id));
  if (!pieces && !Object.keys(rec.finalFiles).length) return; // nothing was ever received: nothing to try again
  await db.transaction(async (tx) => {
    await tx.update(meetings).set({ status: "processing", failureReason: null, updatedAt: now }).where(eq(meetings.id, rec.meetingId));
    await tx.update(transcripts).set({ status: "finalizing", error: null, updatedAt: now }).where(eq(transcripts.meetingId, rec.meetingId));
    // Pieces left: join them first. None: the audio is joined, so only transcribe.
    await tx.update(recordings).set({ status: pieces ? "finalizing" : "ready", updatedAt: now }).where(eq(recordings.id, rec.id));
    await enqueue(tx, pieces ? "finalize" : "repair_gaps", { recordingId: rec.id }, { dedupe: `${pieces ? "finalize" : "repair"}:${rec.id}` });
  });
  await queueAfterTranscript(rec.meetingId, "stop", user.id);
}

/* Transcript ----------------------------------------------------------------------------------------------- */

/**
 * Stores final segments (spec Live logic 5): long ones split at sentence ends, idempotent on (recording, channel,
 * start_ms), counts and the live-text delay updated. Returns the stored rows (new ones only).
 */
export async function appendTranscriptSegments(meetingId: string, recordingId: string, channel: RecordingChannel, segs: Seg[], source: "live" | "repair" | "upload", opts: { mode: string; offsetMs?: number; delays?: number[] }) {
  return db.transaction((tx) => appendSegmentsIn(tx, meetingId, recordingId, channel, segs, source, opts));
}

/** The same inside a transaction of the caller. */
export async function appendSegmentsIn(tx: Q, meetingId: string, recordingId: string, channel: RecordingChannel, segs: Seg[], source: "live" | "repair" | "upload", opts: { mode: string; offsetMs?: number; delays?: number[] }) {
  const [t] = await tx.select().from(transcripts).where(eq(transcripts.meetingId, meetingId));
  if (!t) return [];
  const pieces = segs
    .filter((s) => s.text?.trim())
    .flatMap((s) => splitLong({ ...s, startMs: s.startMs + (opts.offsetMs ?? 0), endMs: s.endMs + (opts.offsetMs ?? 0) }));
  const unsure = pieces.map((s) => (s.unsure ?? []).filter((w) => s.text.includes(w)));
  const rows = pieces
    .map((s) => ({
      transcriptId: t.id,
      recordingId,
      channel,
      speakerLabel: labelFor(channel, opts.mode, s.speaker),
      startMs: Math.max(0, Math.round(s.startMs)),
      endMs: Math.max(Math.round(s.startMs), Math.round(s.endMs)),
      text: s.text.slice(0, 4000),
      detectedLanguage: s.language ?? null,
      confidence: typeof s.confidence === "number" ? s.confidence : null,
      source,
    }));
  // One start holds one line per channel: a second line in the same millisecond moves on by 1 ms (the same words stay where they are).
  const at = new Map<number, string>();
  for (const r of rows) {
    while (at.has(r.startMs) && at.get(r.startMs) !== r.text) r.endMs = Math.max(r.endMs, ++r.startMs);
    at.set(r.startMs, r.text);
  }
  if (!rows.length) return [];
  const saved = await tx.insert(transcriptSegments).values(rows).onConflictDoNothing().returning();
  let metrics = opts.delays?.length ? { ...t.metrics, ...delayMetrics([...(t.metrics.samples ?? []), ...opts.delays]) } : t.metrics;
  // The words the engine doubted, per stored line: the clean-up may correct only these to a name.
  const doubted = Object.fromEntries(rows.flatMap((r, i) => (unsure[i].length ? [[`${r.recordingId}:${r.channel}:${r.startMs}`, unsure[i]]] : [])));
  if (Object.keys(doubted).length) metrics = { ...metrics, unsure: { ...(metrics as { unsure?: object }).unsure, ...doubted } } as typeof metrics;
  await tx
    .update(transcripts)
    .set({ segmentCount: sql`${transcripts.segmentCount} + ${saved.length}`, wordCount: sql`${transcripts.wordCount} + ${saved.reduce((n, s) => n + wordCount(s.text), 0)}`, metrics, updatedAt: new Date() })
    .where(eq(transcripts.id, t.id));
  // Echo lines only exist on online calls (us and them).
  if (opts.mode === "online") await suppressEchoSegments(tx, t.id);
  return saved;
}

export async function suppressEchoSegments(q: Q, transcriptId: string) {
  const segs = await q.select({ id: transcriptSegments.id, speakerLabel: transcriptSegments.speakerLabel, channel: transcriptSegments.channel, startMs: transcriptSegments.startMs, endMs: transcriptSegments.endMs, text: transcriptSegments.text }).from(transcriptSegments).where(eq(transcriptSegments.transcriptId, transcriptId));
  const ids = echoIds(segs);
  if (ids.length) await q.update(transcriptSegments).set({ isSuppressed: true }).where(and(inArray(transcriptSegments.id, ids), eq(transcriptSegments.isSuppressed, false)));
}

/** Echo lines hidden, counts recomputed, transcript ready, meeting ready (spec Stop logic 5). */
export async function finalizeTranscript(meetingId: string) {
  const [t] = await db.select().from(transcripts).where(eq(transcripts.meetingId, meetingId));
  if (!t) return;
  await suppressEchoSegments(db, t.id);
  const segs = await db.select({ text: transcriptSegments.text }).from(transcriptSegments).where(and(eq(transcriptSegments.transcriptId, t.id), eq(transcriptSegments.isSuppressed, false)));
  const gaps = await db.select({ n: sql<number>`count(*)::int` }).from(recordingGaps).innerJoin(recordings, eq(recordings.id, recordingGaps.recordingId)).where(eq(recordings.meetingId, meetingId));
  await db.transaction(async (tx) => {
    await tx
      .update(transcripts)
      .set({ status: "ready", segmentCount: segs.length, wordCount: segs.reduce((n, s) => n + wordCount(s.text), 0), metrics: { ...t.metrics, gaps: gaps[0]?.n ?? 0 }, finalizedAt: t.finalizedAt ?? new Date(), updatedAt: new Date() })
      .where(eq(transcripts.id, t.id));
    await tx.update(meetings).set({ status: "ready", updatedAt: new Date() }).where(and(eq(meetings.id, meetingId), eq(meetings.status, "processing")));
  });
}

/** Lines (visible ones unless `hidden`), with gaps and pauses, after `afterMs` for the live catch-up. */
export async function getTranscript(user: User, meetingId: string, opts: { afterMs?: number; hidden?: boolean } = {}) {
  const a = await requireMeeting(user, meetingId, "view", "transcript");
  const [t] = await db.select().from(transcripts).where(eq(transcripts.meetingId, meetingId));
  if (!t) return { transcript: null, segments: [], gaps: [], pauses: [] };
  const segments = await db
    .select({ id: transcriptSegments.id, channel: transcriptSegments.channel, speakerLabel: transcriptSegments.speakerLabel, startMs: transcriptSegments.startMs, endMs: transcriptSegments.endMs, text: transcriptSegments.text, edited: sql<boolean>`${transcriptSegments.originalText} is not null`, original: transcriptSegments.originalText, isSuppressed: transcriptSegments.isSuppressed, source: transcriptSegments.source })
    .from(transcriptSegments)
    .where(and(eq(transcriptSegments.transcriptId, t.id), opts.hidden ? undefined : eq(transcriptSegments.isSuppressed, false), opts.afterMs !== undefined ? sql`${transcriptSegments.startMs} > ${opts.afterMs}` : undefined))
    .orderBy(asc(transcriptSegments.startMs), asc(transcriptSegments.id));
  const recs = await db.select({ id: recordings.id, pauses: recordings.pauses }).from(recordings).where(eq(recordings.meetingId, meetingId));
  // Transcribing after Stop: the whole recording is one open "gap" until it is done; the page's steps say so, not a "Not recorded" bar.
  const transcribing = t.status === "finalizing" && !liveTranscriptOn();
  const gaps = recs.length && !transcribing ? await db.select({ id: recordingGaps.id, channel: recordingGaps.channel, startMs: recordingGaps.startMs, endMs: recordingGaps.endMs, reason: recordingGaps.reason, status: recordingGaps.status }).from(recordingGaps).where(and(inArray(recordingGaps.recordingId, recs.map((r) => r.id)), ne(recordingGaps.status, "repaired"))) : [];
  return {
    transcript: { id: t.id, status: t.status, provider: t.provider, segmentCount: t.segmentCount, wordCount: t.wordCount, metrics: { p50: t.metrics.p50, p95: t.metrics.p95 } },
    segments,
    gaps,
    pauses: recs.flatMap((r) => r.pauses),
    canEdit: a.level === "edit" || a.level === "full",
  };
}

async function segmentWithAccess(user: User, segmentId: string) {
  const [row] = await db
    .select({ seg: transcriptSegments, meetingId: transcripts.meetingId, tStatus: transcripts.status })
    .from(transcriptSegments)
    .innerJoin(transcripts, eq(transcripts.id, transcriptSegments.transcriptId))
    .where(eq(transcriptSegments.id, uuid.parse(segmentId)));
  if (!row) throw new MeetingError("NOT_FOUND", "This line doesn't exist.");
  await requireMeeting(user, row.meetingId, "edit", "transcript");
  if (row.tStatus !== "ready") throw new MeetingError("CONFLICT", "The transcript can be fixed once the meeting has been processed.");
  return row;
}

/** Fixes a line's text (spec Pause and fix, logic 5); the service's text is kept for Undo. */
export async function editTranscriptSegment(user: User, segmentId: string, text: string) {
  const row = await segmentWithAccess(user, segmentId);
  const clean = z.string().trim().min(1, "A line can't be empty.").max(4000).parse(text);
  if (row.seg.isSuppressed) throw new MeetingError("CONFLICT", "Show hidden lines to edit this one.");
  if (clean === row.seg.text) return;
  await db.transaction(async (tx) => {
    await tx.update(transcriptSegments).set({ text: clean, originalText: row.seg.originalText ?? row.seg.text, editedBy: user.id, editedAt: new Date(), updatedAt: new Date() }).where(eq(transcriptSegments.id, row.seg.id));
    if (row.seg.editedBy === null) await tx.update(transcripts).set({ editedSegmentCount: sql`${transcripts.editedSegmentCount} + 1` }).where(eq(transcripts.id, row.seg.transcriptId));
    await tx.update(meetings).set({ transcriptEditedSinceSummary: true, updatedAt: new Date() }).where(eq(meetings.id, row.meetingId));
  });
}

export async function revertTranscriptSegment(user: User, segmentId: string) {
  const row = await segmentWithAccess(user, segmentId);
  if (row.seg.originalText === null) return;
  await db.transaction(async (tx) => {
    await tx.update(transcriptSegments).set({ text: row.seg.originalText!, originalText: null, editedBy: null, editedAt: new Date(), updatedAt: new Date() }).where(eq(transcriptSegments.id, row.seg.id));
    if (row.seg.editedBy !== null) await tx.update(transcripts).set({ editedSegmentCount: sql`greatest(${transcripts.editedSegmentCount} - 1, 0)` }).where(eq(transcripts.id, row.seg.transcriptId));
    await tx.update(meetings).set({ transcriptEditedSinceSummary: true, updatedAt: new Date() }).where(eq(meetings.id, row.meetingId));
  });
}

/** The first line matching `q` (trigram similarity, then plain contains), for "Open at match". */
export async function findTranscriptHit(user: User, meetingId: string, q: string) {
  await requireMeeting(user, meetingId, "view", "transcript");
  const query = z.string().trim().min(1).max(200).parse(q);
  const rows = await db.execute<{ id: string; start_ms: number }>(sql`
    select s.id, s.start_ms from transcript_segments s join transcripts t on t.id = s.transcript_id
    where t.meeting_id = ${meetingId} and not s.is_suppressed and (s.text ilike ${`%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`} or s.text % ${query})
    order by (s.text ilike ${`%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}) desc, similarity(s.text, ${query}) desc, s.start_ms limit 1`);
  const [hit] = [...rows];
  return hit ? { segmentId: hit.id, startMs: Number(hit.start_ms) } : null;
}

/* Notes --------------------------------------------------------------------------------------------------- */

const MAX_NOTES_BYTES = 500 * 1024;
const blocksSchema = z.array(z.record(z.string(), z.unknown())).max(5000);

async function myNotepad(user: User, meetingId: string) {
  const a = await requireMeeting(user, meetingId, "view");
  // A share recipient with view only has no notepad (spec Live edge cases).
  if (!a.isOwner && !a.isAttendee) throw new MeetingError("FORBIDDEN", "Only attendees have a notepad in this meeting.");
  let [n] = await db.select().from(meetingNotes).where(and(eq(meetingNotes.meetingId, meetingId), eq(meetingNotes.userId, user.id)));
  if (!n) [n] = await db.insert(meetingNotes).values({ meetingId, userId: user.id, content: [] }).onConflictDoNothing().returning();
  if (!n) [n] = await db.select().from(meetingNotes).where(and(eq(meetingNotes.meetingId, meetingId), eq(meetingNotes.userId, user.id)));
  return { a, n };
}

export async function getMyNotes(user: User, meetingId: string) {
  const { n } = await myNotepad(user, meetingId);
  return n;
}

/** Autosave with optimistic versioning (spec Live logic 7): a stale base version is a CONFLICT carrying the server copy. */
export async function saveMyNotes(user: User, meetingId: string, baseVersion: number, content: unknown) {
  const { n } = await myNotepad(user, meetingId);
  const blocks = (await withoutOutsideMentions(user.workspaceId, blocksSchema.parse(content))) as NoteBlock[];
  if (Buffer.byteLength(JSON.stringify(blocks)) > MAX_NOTES_BYTES) throw new MeetingError("LIMIT", "These notes are over 500 KB. Split them into another meeting or page.");
  const r = await db
    .update(meetingNotes)
    .set({ content: blocks, plainText: blocksPlainText(blocks), version: sql`${meetingNotes.version} + 1`, updatedAt: new Date() })
    .where(and(eq(meetingNotes.id, n.id), eq(meetingNotes.version, baseVersion)))
    .returning({ version: meetingNotes.version });
  if (!r.length) {
    const [cur] = await db.select().from(meetingNotes).where(eq(meetingNotes.id, n.id));
    return { ok: false as const, conflict: { version: cur.version, content: cur.content } };
  }
  return { ok: true as const, version: r[0].version };
}

async function editEnhanced(user: User, meetingId: string, fn: (c: NoteBlock[]) => NoteBlock[]) {
  const { n } = await myNotepad(user, meetingId);
  if (!n.enhancedContent) throw new MeetingError("CONFLICT", "These notes haven't been enhanced yet.");
  const next = fn(n.enhancedContent as NoteBlock[]);
  if (Buffer.byteLength(JSON.stringify(next)) > MAX_NOTES_BYTES) throw new MeetingError("LIMIT", "These notes are over 500 KB.");
  await db.update(meetingNotes).set({ enhancedContent: next, updatedAt: new Date() }).where(eq(meetingNotes.id, n.id));
  return next;
}
export const saveEnhancedNotes = async (user: User, meetingId: string, content: unknown) => {
  const blocks = (await withoutOutsideMentions(user.workspaceId, blocksSchema.parse(content))) as NoteBlock[];
  return editEnhanced(user, meetingId, () => blocks);
};
export const keepAiBlocks = (user: User, meetingId: string, ids: string[] | "all") => editEnhanced(user, meetingId, (c) => keepBlocks(c, ids));
export const removeAiBlocks = (user: User, meetingId: string, ids: string[] | "all") => editEnhanced(user, meetingId, (c) => removeBlocks(c, ids));

export async function setNotesView(user: User, meetingId: string, view: "enhanced" | "original") {
  const { n } = await myNotepad(user, meetingId);
  await db.update(meetingNotes).set({ viewMode: z.enum(["enhanced", "original"]).parse(view) }).where(eq(meetingNotes.id, n.id));
}

/* Trash, take over ---------------------------------------------------------------------------------------- */

export async function deleteMeeting(user: User, meetingId: string) {
  const a = await requireMeeting(user, meetingId, "full");
  if (a.meeting.status === "recording" || a.meeting.status === "paused") await stopMeeting(user, meetingId);
  await db.transaction(async (tx) => {
    await tx.update(pages).set({ deletedAt: new Date(), deletedBy: user.id, trashRootId: meetingId }).where(and(eq(pages.id, meetingId), isNull(pages.deletedAt)));
    await meetingAudit(tx, user, meetingId, "trashed");
  });
}

export async function restoreMeeting(user: User, meetingId: string) {
  await requireMeeting(user, meetingId, "full", undefined, { trashed: true });
  await db.transaction(async (tx) => {
    await tx.update(pages).set({ deletedAt: null, deletedBy: null, trashRootId: null, updatedAt: new Date() }).where(eq(pages.id, meetingId));
    await meetingAudit(tx, user, meetingId, "restored");
  });
}

/**
 * Deletes a meeting in Trash for good (audio files, then the page, which cascades every meeting row). Its owner or an
 * organisation owner or admin may; the audit entry stays. Nothing outside Trash is ever deleted this way.
 */
export async function deleteMeetingForever(user: User, meetingId: string) {
  const [row] = await db
    .select({ owner: meetings.ownerUserId, deletedAt: pages.deletedAt, title: pages.title })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(eq(meetings.id, uuid.parse(meetingId)), eq(meetings.workspaceId, user.workspaceId)));
  const allowed = row && (row.owner === user.id || user.role === "owner" || user.role === "admin") && user.active;
  if (!row || !allowed) throw new MeetingError("NOT_FOUND", "This meeting doesn't exist or you can't open it.");
  if (!row.deletedAt) throw new MeetingError("CONFLICT", "Move the meeting to Trash first.");
  const { removeAudioFiles } = await import("./admin");
  for (const r of await db.select({ id: recordings.id }).from(recordings).where(eq(recordings.meetingId, meetingId))) await removeAudioFiles(r.id);
  await db.transaction(async (tx) => {
    await meetingAudit(tx, user, meetingId, "deleted", { title: row.title });
    const dropFiles = await filesOfDeleted(tx, user.workspaceId, [meetingId]);
    await keepHiddenUnder(tx, user.workspaceId, meetingId); // 7.6 AC-25
    await tx.delete(pages).where(eq(pages.id, meetingId));
    await dropFiles();
  });
}

/** Admin only: becomes owner (the previous owner stays an attendee); written to the audit log. Needs no access to content. */
export async function takeOverMeeting(user: User, meetingId: string) {
  if (user.role !== "owner" && user.role !== "admin") throw new MeetingError("FORBIDDEN", "Only organisation owners and admins can take over a meeting.");
  const [m] = await db.select().from(meetings).where(and(eq(meetings.id, uuid.parse(meetingId)), eq(meetings.workspaceId, user.workspaceId)));
  if (!m) throw new MeetingError("NOT_FOUND", "This meeting doesn't exist.");
  if (m.ownerUserId === user.id) return;
  await db.transaction(async (tx) => {
    // The meeting's page and its subpages change owner; meetings nested under it keep their own. First: it takes the lock.
    await rehome(tx, { workspaceId: user.workspaceId, pageId: m.id, home: { ownerId: user.id } });
    await tx.update(meetings).set({ ownerUserId: user.id, updatedAt: new Date() }).where(eq(meetings.id, m.id));
    await tx.insert(meetingAttendees).values({ meetingId: m.id, userId: user.id, displayName: user.name.slice(0, 80) || "Admin", addedBy: user.id }).onConflictDoNothing();
    await tx.insert(meetingNotes).values({ meetingId: m.id, userId: user.id, content: [] }).onConflictDoNothing();
    await tx.insert(schema.auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: m.id, action: "meeting.take_over", detail: { previousOwner: m.ownerUserId } });
  });
}

/* List and search ----------------------------------------------------------------------------------------- */

export const listFilterSchema = z.object({
  templateId: z.uuid().optional(),
  personId: z.uuid().optional(),
  linkedPageId: z.uuid().optional(),
  status: z.enum(MEETING_STATUSES).optional(),
  /** Planned and not yet held (status scheduled, start in the future). */
  upcoming: z.boolean().optional(),
  /** Held or finished: everything but planned and in-progress meetings (the home's Recent section). */
  past: z.boolean().optional(),
  /** Recording or paused (the home's Live now section). */
  live: z.boolean().optional(),
  platform: z.enum(PLATFORM_IDS).optional(),
  contextType: z.enum(MEETING_CONTEXT_TYPES).optional(),
  contextId: z.uuid().optional(),
  teamspaceId: z.uuid().optional(),
  mine: z.boolean().optional(),
  from: z.iso.date().optional(), // held on or after this day, in the workspace time zone
  to: z.iso.date().optional(), // held on or before this day
  trash: z.boolean().optional(),
  cursor: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(50).default(30),
});

export type MeetingListItem = {
  id: string;
  title: string;
  iconEmoji: string | null;
  heldAt: string;
  status: string;
  mode: string;
  typeName: string | null;
  ownerId: string;
  recordedMs: number;
  summaryStatus: string;
  actionItemsTotal: number;
  actionItemsSent: number;
  linkedPageId: string | null;
  contextType: string;
  contextId: string | null;
  contextAccess: string;
  teamspaceId: string | null;
  scheduledEnd: string | null;
  attendees: { userId: string | null; name: string }[];
  attendeeCount: number;
  /** Replies of everyone on the meeting; all zero when the person may not see attendees. */
  rsvp: { yes: number; maybe: number; no: number; awaiting: number };
  overview: string | null;
  failureReason: string | null;
  platform: string;
  /** The call link, only when the person may see it (the meeting page applies the same rule). */
  joinUrl: string | null;
  /** Name of the teamspace or page the meeting lives in; null for personal or when the person can't open it. */
  contextName: string | null;
};

/** Newest first, 30 at a time, cursor on (held_at, id) so equal times keep a stable order (spec List logic 1-3). */
export async function listMeetings(user: User, raw: unknown = {}) {
  const f = listFilterSchema.parse(raw);
  const vis = await visibilityOf(user);
  const tz = f.from || f.to ? (await workspaceMeta(user.workspaceId)).timeZone : "UTC";
  let cursor: { at: string; id: string } | null = null;
  if (f.cursor) {
    const [at, id] = f.cursor.split("_");
    if (at && id && !Number.isNaN(Date.parse(at)) && uuid.safeParse(id).success) cursor = { at, id };
  }
  const rows = await db.execute<{
    id: string; title: string; icon_emoji: string | null; held_at: Date; status: string; mode: string; type_name: string | null; owner_user_id: string; recorded_ms: number; summary_status: string;
    action_items_total: number; action_items_sent: number; linked_page_id: string | null; context_type: string; context_id: string | null; context_access: string; teamspace_id: string | null; scheduled_end: Date | null; show_attendees: boolean; attendees: { userId: string | null; name: string }[]; attendee_count: number; rsvp: { yes: number; maybe: number; no: number; awaiting: number }; overview: string | null; failure_reason: string | null; platform: string; join_url: string | null; show_link: boolean; ts_name: string | null;
  }>(sql`
    select m.id, p.title, p.icon_emoji, m.held_at, m.status, m.mode, m.template_snapshot->>'name' as type_name, m.owner_user_id, m.recorded_ms, m.summary_status,
      m.action_items_total, m.action_items_sent, m.linked_page_id, m.failure_reason, m.context_type, m.context_id, m.context_access, m.teamspace_id, m.scheduled_end,
      coalesce((select json_agg(json_build_object('userId', a.user_id, 'name', a.display_name) order by a.created_at) from (select * from meeting_attendees a where a.meeting_id = m.id order by a.created_at limit 4) a), '[]') as attendees,
      (select count(*)::int from meeting_attendees a where a.meeting_id = m.id) as attendee_count,
      (select json_build_object('yes', count(*) filter (where a.rsvp = 'accepted'), 'maybe', count(*) filter (where a.rsvp = 'tentative'), 'no', count(*) filter (where a.rsvp = 'declined'), 'awaiting', count(*) filter (where a.rsvp = 'pending' and a.user_id is distinct from m.owner_user_id)) from meeting_attendees a where a.meeting_id = m.id) as rsvp,
      (m.owner_user_id = ${user.id}
        ${user.role === "guest" ? sql`` : sql`or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id}) or m.context_access = 'follow'`}
        or exists (select 1 from page_shares s left join meeting_share_scopes sc on sc.share_id = s.id where s.page_id = m.id and (s.user_id = ${user.id} ${shareHolderSql(user, vis)}) and coalesce(sc.include_attendees, true) and (sc.expires_at is null or sc.expires_at > now()) and (s.expires_at is null or s.expires_at > now()) ${guestRowSql(user)})) as show_attendees,
      (select s.overview from meeting_summaries s where s.meeting_id = m.id and s.is_current) as overview,
      m.platform, m.join_url,
      ((${user.role === "guest" ? sql`m.status in ('scheduled', 'recording', 'paused')` : sql`true`}) and m.platform_status = 'ready' and m.join_url is not null and (m.owner_user_id = ${user.id}
        ${user.role === "guest" ? sql`` : sql`or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id}) or m.context_access = 'follow'`}
        or exists (select 1 from page_shares s left join meeting_share_scopes sc on sc.share_id = s.id where s.page_id = m.id and (s.user_id = ${user.id} ${shareHolderSql(user, vis)}) and coalesce(sc.include_join_link, true) and (sc.expires_at is null or sc.expires_at > now()) and (s.expires_at is null or s.expires_at > now()) ${guestRowSql(user)}))) as show_link,
      (select t.name from teamspaces t join teamspace_members tm on tm.teamspace_id = t.id and tm.user_id = ${user.id} where t.id = m.teamspace_id) as ts_name
    from meetings m join pages p on p.id = m.id
    where m.workspace_id = ${user.workspaceId} and ${f.trash ? sql`p.deleted_at is not null and m.owner_user_id = ${user.role === "guest" ? null : user.id}` : sql`p.deleted_at is null`}
      and ${visibleSql(user, vis)}
      ${f.templateId ? sql`and m.template_id = ${f.templateId}` : sql``}
      ${f.personId ? sql`and exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${f.personId})` : sql``}
      ${f.linkedPageId ? sql`and m.linked_page_id = ${f.linkedPageId}` : sql``}
      ${f.status ? sql`and m.status = ${f.status}` : sql``}
      ${f.upcoming ? sql`and m.status = 'scheduled' and m.held_at >= now()` : sql``}
      ${f.past ? sql`and m.status not in ('scheduled', 'recording', 'paused')` : sql``}
      ${f.live ? sql`and m.status in ('recording', 'paused')` : sql``}
      ${f.platform ? sql`and m.platform = ${f.platform}` : sql``}
      ${f.contextType ? sql`and m.context_type = ${f.contextType}` : sql``}
      ${f.contextId ? sql`and m.context_id = ${f.contextId}` : sql``}
      ${f.teamspaceId ? sql`and m.teamspace_id = ${f.teamspaceId}` : sql``}
      ${f.mine ? sql`and m.owner_user_id = ${user.id}` : sql``}
      ${f.from ? sql`and m.held_at >= (${f.from}::date)::timestamp at time zone ${tz}` : sql``}
      ${f.to ? sql`and m.held_at < (${f.to}::date + 1)::timestamp at time zone ${tz}` : sql``}
      ${cursor ? sql`and (m.held_at, m.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``}
    order by m.held_at desc, m.id desc
    limit ${f.limit + 1}`);
  const list = [...rows];
  const more = list.length > f.limit;
  const shown = list.slice(0, f.limit);
  // Page and client contexts show the page's title when the person can open it (ponytail: one lookup per distinct page).
  const pageIds = [...new Set(shown.filter((r) => (r.context_type === "page" || r.context_type === "client") && r.context_id).map((r) => r.context_id!))];
  const pageNames = new Map(await Promise.all(pageIds.map(async (id) => { const p = await pageLevel(user, id); return [id, p?.level && !p.deleted && !p.restricted ? p.title : null] as const; })));
  const items: MeetingListItem[] = shown.map((r) => ({
    id: r.id,
    title: r.title,
    iconEmoji: r.icon_emoji,
    heldAt: new Date(r.held_at).toISOString(),
    status: r.status,
    mode: r.mode,
    typeName: r.type_name,
    ownerId: r.owner_user_id,
    recordedMs: Number(r.recorded_ms),
    summaryStatus: r.summary_status,
    actionItemsTotal: r.action_items_total,
    actionItemsSent: r.action_items_sent,
    linkedPageId: r.linked_page_id,
    contextType: r.context_type,
    contextId: r.context_id,
    contextAccess: r.context_access,
    teamspaceId: r.teamspace_id,
    scheduledEnd: r.scheduled_end ? new Date(r.scheduled_end).toISOString() : null,
    attendees: r.show_attendees ? r.attendees : [],
    attendeeCount: r.show_attendees ? r.attendee_count : 0,
    rsvp: r.show_attendees ? r.rsvp : { yes: 0, maybe: 0, no: 0, awaiting: 0 },
    overview: r.overview,
    failureReason: r.failure_reason,
    platform: r.show_link ? r.platform : "none",
    joinUrl: r.show_link ? r.join_url : null,
    contextName: r.context_type === "teamspace" ? r.ts_name : r.context_id ? (pageNames.get(r.context_id) ?? null) : null,
  }));
  const last = items.at(-1);
  return { items, nextCursor: more && last ? `${last.heldAt}_${last.id}` : null };
}

export type MeetingSearchHit = { id: string; title: string; heldAt: string; where: "Title" | "Notes" | "Summary" | "Transcript" | "Speaker"; snippet: string; atMs: number | null; segmentId: string | null };

/**
 * Search (MT-12): title, the person's own notes and every enhanced notepad they may read (the owner's, when the scope
 * allows notes), summary, transcript (only when the scope allows it), and speaker names. Same visibility rule as
 * the list. ponytail: ILIKE plus trigram over a few thousand meetings; move to a tsvector index when 7.7 search lands.
 */
export async function searchMeetings(user: User, q: string, limit = 20): Promise<MeetingSearchHit[]> {
  const query = z.string().trim().min(1).max(200).parse(q);
  const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const vis = await visibilityOf(user);
  // The 400 newest meetings I can see are picked first, so only their notes and lines are read, not every meeting's.
  const rows = await db.execute<{ id: string; title: string; held_at: Date; owner_user_id: string; t_hit: boolean; notes_hit: string | null; sum_hit: string | null; seg_id: string | null; seg_text: string | null; seg_ms: number | null; spk_id: string | null; spk_name: string | null; spk_text: string | null; spk_ms: number | null }>(sql`
    with newest as materialized (
      select m.id from meetings m join pages p on p.id = m.id
      where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and ${visibleSql(user, vis)}
      order by m.held_at desc limit 400)
    select m.id, p.title, m.held_at, m.owner_user_id,
      p.title ilike ${like} as t_hit,
      (select n.plain_text from meeting_notes n where n.meeting_id = m.id and n.user_id = ${user.id} and n.plain_text ilike ${like} limit 1) as notes_hit,
      (select s.overview || ' ' || coalesce((select string_agg(x->>'text', ' ') from jsonb_array_elements(s.key_points || s.decisions) x), '') from meeting_summaries s
         where s.meeting_id = m.id and s.is_current and (s.overview ilike ${like} or (s.key_points || s.decisions)::text ilike ${like}) limit 1) as sum_hit,
      seg.id as seg_id, seg.text as seg_text, seg.start_ms as seg_ms,
      spk.id as spk_id, spk.name as spk_name, spk.text as spk_text, spk.start_ms as spk_ms
    from newest join meetings m on m.id = newest.id join pages p on p.id = m.id
    left join lateral (
      -- One transcript per meeting, named as a value so the lines are read in time order and stop at the first match.
      select s.id, s.text, s.start_ms from transcript_segments s
      where s.transcript_id = (select t.id from transcripts t where t.meeting_id = m.id) and not s.is_suppressed and s.text ilike ${like} order by s.start_ms limit 1
    ) seg on true
    left join lateral (
      -- A speaker's name (the attendee who owns the label, or the recorder for "us"): their first line. The names that
      -- match are found first, so lines are only read for a meeting that has such a speaker.
      select first.id, first.text, first.start_ms, who.name
      from (
        select a.speaker_label as label, a.display_name as name from meeting_attendees a
          where a.meeting_id = m.id and a.speaker_label is not null and a.display_name ilike ${like}
        union all
        select 'us', ou.name from users ou where ou.id = m.owner_user_id and ou.name ilike ${like}
          and not exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.speaker_label = 'us' and a.display_name is not null)
      ) who
      cross join lateral (
        select s.id, s.text, s.start_ms from transcript_segments s
        where s.transcript_id = (select t.id from transcripts t where t.meeting_id = m.id) and s.speaker_label = who.label and not s.is_suppressed order by s.start_ms limit 1
      ) first
      order by first.start_ms limit 1
    ) spk on true
    order by m.held_at desc`);
  const hits: MeetingSearchHit[] = [];
  const cut = (text: string) => {
    const i = text.toLowerCase().indexOf(query.toLowerCase());
    const from = Math.max(0, i - 60);
    return `${from > 0 ? "…" : ""}${text.slice(from, Math.max(i, 0) + query.length + 80).trim()}${text.length > i + query.length + 80 ? "…" : ""}`;
  };
  // The transcript is part of the scope: asked for all the meetings a line could come from, at once.
  const spoken = rows.filter((r) => !r.t_hit && !r.notes_hit && !r.sum_hit && (r.seg_id || r.spk_id)).map((r) => r.id);
  const access = spoken.length ? await (await import("./core")).meetingAccessMany(user, spoken) : null;
  for (const r of rows) {
    if (hits.length >= limit) break;
    const base = { id: r.id, title: r.title, heldAt: new Date(r.held_at).toISOString(), atMs: null, segmentId: null };
    if (r.t_hit) hits.push({ ...base, where: "Title", snippet: r.title });
    else if (r.notes_hit) hits.push({ ...base, where: "Notes", snippet: cut(r.notes_hit) });
    else if (r.sum_hit) hits.push({ ...base, where: "Summary", snippet: cut(r.sum_hit) });
    else if (r.seg_id || r.spk_id) {
      const acc = access!.get(r.id);
      if (!acc?.scope.transcript) continue;
      if (r.seg_id) hits.push({ ...base, where: "Transcript", snippet: cut(r.seg_text ?? ""), atMs: Number(r.seg_ms), segmentId: r.seg_id });
      else hits.push({ ...base, where: "Speaker", snippet: `${r.spk_name}: ${r.spk_text ?? ""}`.slice(0, 200), atMs: Number(r.spk_ms), segmentId: r.spk_id });
    }
  }
  return hits;
}

/* The meeting page ------------------------------------------------------------------------------------------ */

/** Where the meeting lives, for the context chip; the name is blank when the person can't open that page or teamspace. */
async function contextLabel(user: User, m: typeof meetings.$inferSelect) {
  let name: string | null = null;
  if (m.contextType === "teamspace" && m.teamspaceId) {
    const [t] = await db.select({ name: schema.teamspaces.name }).from(schema.teamspaces).innerJoin(schema.teamspaceMembers, eq(schema.teamspaceMembers.teamspaceId, schema.teamspaces.id)).where(and(eq(schema.teamspaces.id, m.teamspaceId), eq(schema.teamspaceMembers.userId, user.id)));
    name = t?.name ?? null;
  } else if ((m.contextType === "page" || m.contextType === "client") && m.contextId) {
    const p = await pageLevel(user, m.contextId);
    name = p?.level && !p.deleted ? p.title : null;
  }
  return { type: m.contextType, id: m.contextId, access: m.contextAccess, teamspaceId: m.teamspaceId, name };
}

/** A fingerprint of what moves while a meeting is processed: statuses and progress only, hashed. Callers check access. */
export async function meetingState(meetingId: string, userId: string): Promise<string> {
  const [row] = await db.execute<{ state: string }>(sql`
    select md5(concat_ws('|', m.status, m.summary_status, m.summary_progress, m.failure_reason,
      (select concat_ws(',', t.status, t.segment_count, t.edited_segment_count, t.metrics->>'progress') from transcripts t where t.meeting_id = m.id),
      (select string_agg(r.id::text || r.status, ',' order by r.id) from recordings r where r.meeting_id = m.id),
      (select concat_ws(',', s.id, s.status) from meeting_summaries s where s.meeting_id = m.id order by s.version_no desc limit 1),
      (select n.enhance_status from meeting_notes n where n.meeting_id = m.id and n.user_id = ${userId}))) as state
    from meetings m where m.id = ${meetingId}`);
  return row?.state ?? "";
}

/** Everything the meeting page shows, clipped to the person's scope on the server (spec Sharing logic 5). */
export async function getMeeting(user: User, meetingId: string) {
  const a = await requireMeeting(user, meetingId, "view");
  const { scope, reveal, meeting: m } = a;
  // Read first: something that changes while the rest loads is then seen by the page's next poll.
  const state = await meetingState(meetingId, user.id);
  const [{ settings, timeZone }, attendees, recs, [transcript], [summary], owner] = await Promise.all([
    workspaceMeta(user.workspaceId),
    db.select({ id: meetingAttendees.id, userId: meetingAttendees.userId, name: meetingAttendees.displayName, email: meetingAttendees.email, isExternal: meetingAttendees.isExternal, speakerLabel: meetingAttendees.speakerLabel, role: meetingAttendees.role, rsvp: meetingAttendees.rsvp, guestUserId: meetingAttendees.guestUserId }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId)).orderBy(asc(meetingAttendees.createdAt)),
    db.select().from(recordings).where(eq(recordings.meetingId, meetingId)).orderBy(asc(recordings.createdAt)),
    db.select({ id: transcripts.id, status: transcripts.status, provider: transcripts.provider, segmentCount: transcripts.segmentCount, wordCount: transcripts.wordCount, editedSegmentCount: transcripts.editedSegmentCount, progress: sql<string | null>`${transcripts.metrics}->>'progress'`, stalled: sql<boolean>`${transcripts.metrics} ? 'stalled'` }).from(transcripts).where(eq(transcripts.meetingId, meetingId)),
    db.select().from(meetingSummaries).where(and(eq(meetingSummaries.meetingId, meetingId), eq(meetingSummaries.isCurrent, true))),
    db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, m.ownerUserId)),
  ]);
  const [pg] = await db.select({ editedAt: pages.lastEditedAt, props: pages.props }).from(pages).where(eq(pages.id, meetingId));
  const notesAt = typeof pg?.props?.notesAt === "number" ? pg.props.notesAt : null;
  const [latest] = await db.select({ status: meetingSummaries.status, error: meetingSummaries.error, id: meetingSummaries.id, language: meetingSummaries.language }).from(meetingSummaries).where(eq(meetingSummaries.meetingId, meetingId)).orderBy(desc(meetingSummaries.versionNo)).limit(1);
  const linked = m.linkedPageId ? await pageLevel(user, m.linkedPageId) : null;
  const guest = user.role === "guest";
  const showLink = reveal.join_link && (!guest || m.status === "scheduled" || m.status === "recording" || m.status === "paused");
  const context = await contextLabel(user, m);
  const notepad = a.isOwner || a.isAttendee ? await getMyNotes(user, meetingId) : null;
  // The owner's enhanced notes, for share recipients whose scope includes notes.
  const ownerNotes = !notepad && scope.notes ? (await db.select({ enhancedContent: meetingNotes.enhancedContent }).from(meetingNotes).where(and(eq(meetingNotes.meetingId, meetingId), eq(meetingNotes.userId, m.ownerUserId))))[0]?.enhancedContent ?? null : null;
  const { aiConfigured } = await import("./ai");
  // Page analytics counters (7.4 page_stats), for people who can edit: views, and who last edited when.
  const stats =
    a.level === "edit" || a.level === "full"
      ? ([
          ...(await db.execute<{ views: number; viewers: number; le: Date | null; le_name: string | null }>(sql`
            select coalesce(s.view_count, 0)::int views, (select count(*)::int from page_person_stats x where x.page_id = ${meetingId} and x.views > 0) viewers, s.last_edited_at le, e.name le_name
            from (select 1) one left join page_stats s on s.page_id = ${meetingId} left join users e on e.id = s.last_edited_by`)),
        ][0] ?? null)
      : null;
  return {
    id: m.id,
    state,
    liveTranscript: liveTranscriptOn(),
    stats: stats && { views: stats.views, viewers: stats.viewers, lastEdit: stats.le ? { name: stats.le_name, at: new Date(stats.le).toISOString() } : null },
    title: a.title,
    level: a.level,
    scope,
    /** Whether the notes page itself may be opened (collabToken refuses it otherwise). */
    bodyOpen: bodyShown(scope, reveal, guest),
    isOwner: a.isOwner,
    isAttendee: a.isAttendee,
    timeZone,
    meeting: {
      mode: m.mode,
      language: m.language,
      status: m.status,
      stoppedReason: m.stoppedReason,
      heldAt: m.heldAt.toISOString(),
      startedAt: m.startedAt?.toISOString() ?? null,
      endedAt: m.endedAt?.toISOString() ?? null,
      recordedMs: m.recordedMs,
      templateId: m.templateId,
      templateSnapshot: m.templateSnapshot,
      summaryStatus: m.summaryStatus,
      summaryProgress: m.summaryProgress,
      transcriptEditedSinceSummary: m.transcriptEditedSinceSummary,
      actionItemsTotal: m.actionItemsTotal,
      actionItemsSent: m.actionItemsSent,
      failureReason: m.failureReason,
      consentText: m.consentText,
      phoneNumber: scope.transcript && !guest ? m.phoneNumber : null,
      scheduledEnd: m.scheduledEnd?.toISOString() ?? null,
      timeZone: m.timeZone,
      // Agenda, place and link come with the share's checkboxes; a client sees the link only while the meeting is scheduled or live.
      agenda: reveal.agenda ? m.agenda : null,
      location: reveal.agenda ? m.location : null,
      dialIn: reveal.agenda && typeof m.options.dialIn === "string" ? m.options.dialIn : null,
      notetaker: notetakerView(m, settings),
      options: { waitingRoom: m.options.waitingRoom === true, emailInvites: m.options.emailInvites === true, autoTranscribe: m.options.autoTranscribe === true, reminderMinutes: typeof m.options.reminderMinutes === "number" ? m.options.reminderMinutes : null, seriesId: typeof m.options.seriesId === "string" ? m.options.seriesId : null },
      platform: showLink ? m.platform : "none",
      joinUrl: showLink ? m.joinUrl : null,
      platformStatus: showLink ? m.platformStatus : "none",
      platformError: showLink ? m.platformError : null,
    },
    context,
    owner: owner[0] ?? null,
    attendees: !reveal.attendees ? attendees.filter((x) => x.userId === user.id) : a.isOwner || a.isAttendee ? attendees : attendees.map((x) => ({ ...x, email: null })),
    linkedPage: m.linkedPageId ? (linked?.level && !linked.deleted ? { id: m.linkedPageId, title: linked.title } : { id: null, title: "Page not available" }) : null,
    recordings: recs.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      channels: r.channels,
      durationMs: r.durationMs,
      pauses: r.pauses,
      sourceName: scope.transcript ? r.sourceName : null,
      audio: scope.audio ? Object.keys(r.finalFiles) : [],
      totalBytes: a.isOwner ? r.totalBytes : null,
      deleteAfter: r.deleteAfter,
      deleteStatus: r.deleteStatus,
      audioDeletedAt: r.audioDeletedAt?.toISOString() ?? null,
    })),
    transcript: scope.transcript ? (transcript ?? null) : null,
    summary: summary
      ? { id: summary.id, versionNo: summary.versionNo, overview: summary.overview, keyPoints: summary.keyPoints, decisions: summary.decisions, noteKind: summary.noteKind, title: summary.title, tldr: summary.tldr, topics: summary.topics, openQuestions: summary.openQuestions, followUps: summary.followUps, sections: summary.sections, trigger: summary.trigger, edited: summary.edited, editedBy: summary.editedBy, model: summary.model, finishedAt: summary.finishedAt?.toISOString() ?? null }
      : null,
    latestSummary: latest ?? null,
    /** Someone typed in the notes page after the AI wrote it (the editor saves a few seconds after the write, hence the margin). */
    notesEdited: notesAt !== null && Boolean(pg?.editedAt) && pg!.editedAt!.getTime() > notesAt + 30_000,
    notepad: notepad && { version: notepad.version, content: notepad.content, enhancedContent: notepad.enhancedContent, enhanceStatus: notepad.enhanceStatus, enhanceError: notepad.enhanceError, enhancedFromVersion: notepad.enhancedFromVersion, viewMode: notepad.viewMode },
    ownerNotes,
    aiConfigured: await aiConfigured(user.workspaceId),
    retentionDays: settings.audioRetentionDays,
  };
}
export type MeetingView = Awaited<ReturnType<typeof getMeeting>>;

/* Files on disk ------------------------------------------------------------------------------------------- */

/** Reads a chunk file back (finalize, recover). */
export const readChunk = (key: string) => readFile(storagePath(key));
export const removeKey = (key: string) => rm(storagePath(key), { force: true, recursive: true });
export const newId = () => randomUUID();
