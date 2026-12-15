/*
 * 7.3 MT-13/MT-14/MT-21: audio access and retention, share scopes, Settings ▸ Meetings, voice profiles.
 * Audio is never deleted by time alone: the daily pass marks it due and reminds; a person confirms (spec Audio logic 3).
 */
import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { stat } from "node:fs/promises";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { dayIn, reminderAction, type Scope } from "../../lib/meetings/access";
import { patchMeetingSettings, type MeetingSettings } from "../../lib/meetings/settings";
import { db, schema } from "../db";
import { getCredential } from "../integrations";
import { open as openSecret } from "../secret-box";
import { adminIds, enqueue, ensureDir, MeetingError, notify, requireMeeting, storageKey, storagePath, workspaceMeta, dataRoot, type User } from "./core";

const { meetings, recordings, recordingChunks, pages, users, pageShares, meetingShareScopes, workspaces, voiceProfiles } = schema;
const uuid = z.uuid();
const isAdmin = (u: User) => u.role === "owner" || u.role === "admin";

/* Audio --------------------------------------------------------------------------------------------------- */

/** The file to stream for a recording's channel; needs view access and audio in the scope. */
export async function audioFile(user: User, recordingId: string, channel: string) {
  const [rec] = await db.select().from(recordings).where(eq(recordings.id, uuid.parse(recordingId)));
  if (!rec) throw new MeetingError("NOT_FOUND", "This recording doesn't exist.");
  await requireMeeting(user, rec.meetingId, "view", "audio");
  const f = rec.finalFiles[channel as keyof typeof rec.finalFiles];
  if (!f || rec.deleteStatus === "deleted") throw new MeetingError("NOT_FOUND", "This audio was deleted or isn't ready yet.");
  const file = storagePath(f.storage_key);
  const s = await stat(file).catch(() => null);
  if (!s) throw new MeetingError("NOT_FOUND", "This audio was deleted or isn't ready yet.");
  return { file, size: s.size, mime: f.mime };
}

/** The owner or an org admin (admins pass for audio housekeeping only; they never see content here). */
async function recordingForHousekeeping(user: User, recordingId: string) {
  const [row] = await db.select({ rec: recordings, m: meetings }).from(recordings).innerJoin(meetings, eq(meetings.id, recordings.meetingId)).where(and(eq(recordings.id, uuid.parse(recordingId)), eq(meetings.workspaceId, user.workspaceId)));
  if (!row) throw new MeetingError("NOT_FOUND", "This recording doesn't exist.");
  if (row.m.ownerUserId !== user.id && !isAdmin(user)) throw new MeetingError("FORBIDDEN", "Only the meeting's owner or an admin can manage its audio.");
  return row;
}

/** "Delete audio" (one or many): marks who confirmed and queues the file removal. */
export async function confirmAudioDeletion(user: User, recordingIds: string[]) {
  const ids = z.array(z.uuid()).min(1).max(200).parse(recordingIds);
  for (const id of ids) {
    const { rec } = await recordingForHousekeeping(user, id);
    if (rec.deleteStatus === "deleted") continue;
    await db.update(recordings).set({ deletionConfirmedBy: user.id, updatedAt: new Date() }).where(eq(recordings.id, rec.id));
    await enqueue(db, "remove_audio", { recordingId: rec.id }, { dedupe: `remove_audio:${rec.id}` });
  }
}
export const deleteAudioNow = (user: User, recordingId: string) => confirmAudioDeletion(user, [recordingId]);

/** "Keep longer": the date moves to today plus the days; the recording is kept again. */
export async function extendAudioRetention(user: User, recordingId: string, days: number) {
  const { rec, m } = await recordingForHousekeeping(user, recordingId);
  const d = z.number().int().min(1).max(365).parse(days);
  const { timeZone } = await workspaceMeta(m.workspaceId);
  const base = new Date(`${dayIn(new Date(), timeZone)}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + d);
  await db.update(recordings).set({ deleteAfter: base.toISOString().slice(0, 10), deleteStatus: "kept", lastRemindedAt: null, updatedAt: new Date() }).where(and(eq(recordings.id, rec.id), ne(recordings.deleteStatus, "deleted")));
}

/** Settings ▸ Meetings ▸ Audio waiting for deletion (admins): metadata only. */
export async function listAudioDue(user: User) {
  if (!isAdmin(user)) throw new MeetingError("FORBIDDEN", "Only owners and admins can see this list.");
  const rows = await db
    .select({ id: recordings.id, meetingId: meetings.id, title: pages.title, owner: users.name, heldAt: meetings.heldAt, deleteAfter: recordings.deleteAfter, bytes: recordings.totalBytes, error: recordings.deleteError, confirmed: isNotNull(recordings.deletionConfirmedBy) })
    .from(recordings)
    .innerJoin(meetings, eq(meetings.id, recordings.meetingId))
    .innerJoin(pages, eq(pages.id, meetings.id))
    .innerJoin(users, eq(users.id, meetings.ownerUserId))
    .where(and(eq(meetings.workspaceId, user.workspaceId), eq(recordings.deleteStatus, "due"), isNull(pages.deletedAt)))
    .orderBy(asc(recordings.deleteAfter));
  const [totals] = await db
    .select({ bytes: sql<number>`coalesce(sum(${recordings.totalBytes}), 0)::bigint`, count: sql<number>`count(*)::int` })
    .from(recordings)
    .innerJoin(meetings, eq(meetings.id, recordings.meetingId))
    .where(and(eq(meetings.workspaceId, user.workspaceId), ne(recordings.deleteStatus, "deleted")));
  return { due: rows, totalBytes: Number(totals?.bytes ?? 0), recordings: totals?.count ?? 0 };
}

/** Worker job meetings.remove_audio: deletes the files, keeps transcript, summary and notes. */
export async function removeAudioFiles(recordingId: string) {
  const [row] = await db.select({ rec: recordings, ws: meetings.workspaceId }).from(recordings).innerJoin(meetings, eq(meetings.id, recordings.meetingId)).where(eq(recordings.id, recordingId));
  if (!row || row.rec.deleteStatus === "deleted") return 0;
  const { rm } = await import("node:fs/promises");
  const dir = path.join(dataRoot(), "ws", row.ws, row.rec.id);
  let freed = 0;
  try {
    const { readdir } = await import("node:fs/promises");
    const walk = async (d: string): Promise<number> => {
      let n = 0;
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) n += e.isDirectory() ? await walk(path.join(d, e.name)) : ((await stat(path.join(d, e.name)).catch(() => null))?.size ?? 0);
      return n;
    };
    freed = await walk(dir);
    await rm(dir, { recursive: true, force: true });
    if (await stat(dir).catch(() => null)) throw new Error("The audio folder is still there.");
  } catch (e) {
    await db.update(recordings).set({ deleteError: `Couldn't delete audio: ${(e as Error).message}` }).where(eq(recordings.id, recordingId));
    throw e;
  }
  await db.transaction(async (tx) => {
    await tx.delete(recordingChunks).where(eq(recordingChunks.recordingId, recordingId));
    await tx.update(recordings).set({ finalFiles: {}, totalBytes: 0, deleteStatus: "deleted", audioDeletedAt: new Date(), deleteError: null, updatedAt: new Date() }).where(eq(recordings.id, recordingId));
  });
  console.log(`[meetings] audio removed for recording ${recordingId}: ${freed} bytes freed`);
  return freed;
}

/** Daily pass (spec Audio logic 2): due dates reached become due; owners (and admins the first time) are reminded. */
export async function queueAudioReminders(now = new Date()) {
  const rows = await db
    .select({ rec: recordings, m: meetings, title: pages.title, ownerActive: users.active })
    .from(recordings)
    .innerJoin(meetings, eq(meetings.id, recordings.meetingId))
    .innerJoin(pages, eq(pages.id, meetings.id))
    .innerJoin(users, eq(users.id, meetings.ownerUserId))
    .where(and(inArray(recordings.deleteStatus, ["kept", "due"]), isNotNull(recordings.deleteAfter), isNull(pages.deletedAt), isNull(recordings.deletionConfirmedBy)));
  let reminded = 0;
  for (const r of rows) {
    const { timeZone, settings } = await workspaceMeta(r.m.workspaceId);
    const a = reminderAction({ deleteAfter: r.rec.deleteAfter, deleteStatus: r.rec.deleteStatus, lastRemindedAt: r.rec.lastRemindedAt, ready: r.rec.status === "ready" }, dayIn(now, timeZone), settings.audioReminderDays, now);
    if (!a.due) continue;
    await db.update(recordings).set({ deleteStatus: "due", ...(a.remind ? { lastRemindedAt: now } : {}) }).where(eq(recordings.id, r.rec.id));
    if (!a.remind) continue;
    const to = [...(r.ownerActive ? [r.m.ownerUserId] : []), ...(a.first || !r.ownerActive ? await adminIds(r.m.workspaceId) : [])];
    await notify(db, { workspaceId: r.m.workspaceId, userIds: to, actorId: null, meetingId: r.m.id, sourceId: `audio-due:${r.rec.id}:${dayIn(now, timeZone)}`, subject: `Audio from ${r.title || "a meeting"} is due for deletion`, message: "Open the meeting to delete it or keep it longer." });
    reminded++;
  }
  return reminded;
}

/**
 * Daily purge: meetings in Trash past the retention period lose their audio, then their page (which cascades the
 * meeting rows). Also removes audio folders whose recording row is gone (a page deleted for good from /trash).
 */
export async function purgeMeetings(retentionDays = Number(process.env.PBS_TRASH_DAYS ?? 30)) {
  const old = await db.select({ id: meetings.id }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(and(isNotNull(pages.deletedAt), lte(pages.deletedAt, new Date(Date.now() - retentionDays * 86_400_000))));
  for (const m of old) {
    for (const r of await db.select({ id: recordings.id }).from(recordings).where(eq(recordings.meetingId, m.id))) await removeAudioFiles(r.id).catch(() => undefined);
    await db.delete(pages).where(eq(pages.id, m.id));
  }
  const { readdir, rm } = await import("node:fs/promises");
  for (const ws of await readdir(path.join(dataRoot(), "ws")).catch(() => [] as string[]))
    for (const rid of await readdir(path.join(dataRoot(), "ws", ws)).catch(() => [] as string[])) {
      if (!/^[0-9a-f-]{36}$/.test(rid)) continue;
      const [r] = await db.select({ id: recordings.id }).from(recordings).where(eq(recordings.id, rid));
      if (!r) await rm(path.join(dataRoot(), "ws", ws, rid), { recursive: true, force: true });
    }
  return old.length;
}

/* Share scopes (MT-13) ---------------------------------------------------------------------------------------- */

const scopeInput = z.object({ action_items: z.boolean(), notes: z.boolean(), transcript: z.boolean(), audio: z.boolean() });

/** The meeting's page shares with what each may see (no scope row: the defaults for a member or a guest). */
export async function listShareScopes(user: User, meetingId: string) {
  await requireMeeting(user, meetingId, "full");
  const rows = await db
    .select({ shareId: pageShares.id, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, level: pageShares.level, name: sql<string>`coalesce(${users.name}, (select t.name from teamspaces t where t.id = ${pageShares.teamspaceId}))`, role: users.role, scope: meetingShareScopes })
    .from(pageShares)
    .leftJoin(users, eq(users.id, pageShares.userId))
    .leftJoin(meetingShareScopes, eq(meetingShareScopes.shareId, pageShares.id))
    .where(eq(pageShares.pageId, meetingId));
  return rows.map((r) => {
    const guest = r.role === "guest";
    const s = r.scope;
    const scope: Omit<Scope, "summary"> = s
      ? { action_items: s.includeActionItems, notes: s.includeNotes, transcript: s.includeTranscript, audio: s.includeAudio }
      : { action_items: true, notes: false, transcript: !guest, audio: false };
    return { shareId: r.shareId, userId: r.userId, teamspaceId: r.teamspaceId, name: r.name, level: r.level, guest, scope };
  });
}

export async function setShareScope(user: User, meetingId: string, shareId: string, raw: unknown) {
  await requireMeeting(user, meetingId, "full");
  const s = scopeInput.parse(raw);
  const [share] = await db.select().from(pageShares).where(and(eq(pageShares.id, uuid.parse(shareId)), eq(pageShares.pageId, meetingId)));
  if (!share) throw new MeetingError("NOT_FOUND", "This share was removed.");
  const values = { includeActionItems: s.action_items, includeNotes: s.notes, includeTranscript: s.transcript, includeAudio: s.audio, updatedAt: new Date() };
  await db
    .insert(meetingShareScopes)
    .values({ meetingId, shareId: share.id, createdBy: user.id, ...values })
    .onConflictDoUpdate({ target: meetingShareScopes.shareId, set: values });
}

/* Settings ▸ Meetings ----------------------------------------------------------------------------------------- */

export async function getMeetingSettings(user: User) {
  return (await workspaceMeta(user.workspaceId)).settings;
}

export async function updateMeetingSettings(user: User, patch: Partial<MeetingSettings>) {
  if (!isAdmin(user)) throw new MeetingError("FORBIDDEN", "Only owners and admins can change meeting settings.");
  return db.transaction(async (tx) => {
    const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId)).for("update");
    const { readMeetingSettings } = await import("../../lib/meetings/settings");
    const next = patchMeetingSettings(readMeetingSettings(ws?.settings), patch);
    await tx.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ meetings: next })}::jsonb` }).where(eq(workspaces.id, user.workspaceId));
    return next;
  });
}

/* Voice profiles (MT-21) -------------------------------------------------------------------------------------- */

export const VOICE_CONSENT =
  "I agree that PBS records about 30 seconds of my voice and turns it into a voice profile (a set of numbers that describes my voice, a biometric). It is used only in this organisation, only to suggest my name on meeting transcripts. I can delete it at any time, and it is deleted when I leave the organisation.";

/** The embedding service (docs/meetings.md, "Voice profiles"): VOICE_EMBED_URL. Unset: profiles wait in "not configured". */
export const voiceServiceConfigured = async (workspaceId: string) => Boolean(await getCredential(workspaceId, "voice_embed"));

export async function getVoiceProfile(user: User) {
  const [p] = await db.select({ status: voiceProfiles.status, error: voiceProfiles.error, consentedAt: voiceProfiles.consentedAt, modelVersion: voiceProfiles.modelVersion, updatedAt: voiceProfiles.updatedAt }).from(voiceProfiles).where(eq(voiceProfiles.userId, user.id));
  return { profile: p ?? null, serviceConfigured: await voiceServiceConfigured(user.workspaceId), consentText: VOICE_CONSENT };
}

/** Saves the enrolment sample after the consent screen and queues the embedding. Replaces an earlier profile. */
export async function saveVoiceSample(user: User, input: { consent: boolean; bytes: Uint8Array; mime: string }) {
  if (!input.consent) throw new MeetingError("VALIDATION", "Agree to the notice to save a voice profile.");
  if (user.role === "guest") throw new MeetingError("FORBIDDEN", "Voice profiles are for members of the organisation.");
  if (input.bytes.byteLength < 10_000 || input.bytes.byteLength > 8 * 1024 * 1024) throw new MeetingError("VALIDATION", "Record about 30 seconds and try again.");
  const dir = await ensureDir(path.join(dataRoot(), "ws", user.workspaceId, "voice"));
  const file = path.join(dir, `${user.id}.${input.mime.includes("mp4") ? "m4a" : input.mime.includes("ogg") ? "ogg" : "webm"}`);
  await writeFile(file, input.bytes);
  const values = { status: "pending" as const, error: null, embedding: null, modelVersion: null, sampleKey: storageKey(file), consentedAt: new Date(), consentText: VOICE_CONSENT, updatedAt: new Date() };
  const [p] = await db.insert(voiceProfiles).values({ workspaceId: user.workspaceId, userId: user.id, ...values }).onConflictDoUpdate({ target: voiceProfiles.userId, set: values }).returning({ id: voiceProfiles.id });
  if (await voiceServiceConfigured(user.workspaceId)) await enqueue(db, "voice_embed", { profileId: p.id }, { dedupe: `voice:${p.id}` });
}

/** Deletes the profile and any sample on disk. Also run when someone leaves (users row deleted: cascade). */
export async function deleteVoiceProfile(user: User) {
  const [p] = await db.select().from(voiceProfiles).where(eq(voiceProfiles.userId, user.id));
  if (!p) return;
  if (p.sampleKey) await (await import("node:fs/promises")).rm(storagePath(p.sampleKey), { force: true });
  await db.delete(voiceProfiles).where(eq(voiceProfiles.id, p.id));
}

/** Decrypts a stored embedding (for the matcher). */
export const readEmbedding = (sealed: string) => JSON.parse(openSecret(sealed)) as number[];

