"use server";
/*
 * 7.3 Meetings: server actions over src/server/meetings/* (the services check access; these only add the signed-in
 * person and turn errors into { ok: false, error }). Binary uploads and audio go through route handlers under
 * /api/meetings. Every result is { ok: true, data } | { ok: false, error, code }.
 */
import { AppError } from "./app-error";
import { unstable_rethrow } from "next/navigation";
import { isClient } from "@/lib/access";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { limited } from "./meetings/ratelimit";
import type { PlatformId } from "@/lib/integrations";
import { signStreamToken, type RtRole } from "@/lib/meetings/rt-token";
import type { MeetingSettings } from "@/lib/meetings/settings";
import * as admin from "./meetings/admin";
import * as ask from "./meetings/ask";
import * as brief from "./meetings/brief";
import * as cal from "./meetings/calendar";
import * as ctxs from "./meetings/context";
import { MeetingError, workspaceMeta } from "./meetings/core";
import * as link from "./meetings/link";
import * as nt from "./meetings/notetaker";
import * as people from "./meetings/people";
import * as sharing from "./meetings/sharing";
import * as svc from "./meetings/service";
import * as sum from "./meetings/summary";
import * as tasks from "./meetings/tasks";
import * as tpl from "./meetings/templates";
import { getSignedInUser, getCurrentUser } from "./session";
import { currentSessionId } from "./auth";
import { DriveError } from "./google/drive-client";

export type Result<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };

async function run<T>(fn: (user: Awaited<ReturnType<typeof getCurrentUser>>) => Promise<T>, refresh?: string): Promise<Result<T>> {
  try {
    const data = await fn(await getCurrentUser());
    if (refresh) revalidatePath(refresh);
    return { ok: true, data };
  } catch (e) {
    if (e instanceof MeetingError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof DriveError) return { ok: false, error: e.message, code: e.code }; // the Google Doc export
    if (e instanceof AppError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again.", code: "VALIDATION" };
    unstable_rethrow(e); // redirect() / notFound()
    console.error("[meetings]", e instanceof Error ? e.message : e);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}

/** Calls that reach Claude, a calendar provider, mail or other people: at most `max` a minute per person and kind. */
async function throttle(user: { id: string }, kind: string, max: number) {
  if (await limited(`${kind}:${user.id}`, max)) throw new MeetingError("LIMIT", "You're doing that too often. Wait a minute and try again.");
}

/* Gateway tokens -------------------------------------------------------------------------------------------- */

/** A 60-second token for the live socket: capture for the owner while recording, else watch. */
export async function streamToken(meetingId: string, role: RtRole) {
  // R33-2: answered, not redirected, so a recording stops cleanly instead of the page being taken away.
  if (!(await getSignedInUser())) return { ok: false as const, error: "Your session has ended.", code: "SIGNED_OUT" };
  return run(async (user) => {
    const { meetingAccess } = await import("./meetings/core");
    const a = await meetingAccess(user, meetingId);
    if (!a || !a.scope.transcript) throw new MeetingError("NOT_FOUND", "This meeting doesn't exist or you can't open it.");
    const r: RtRole = role === "capture" && a.isOwner ? "capture" : "watch";
    return { token: signStreamToken({ userId: user.id, name: user.name, meetingId, level: a.level, role: r, session: await currentSessionId() }), role: r, url: process.env.NEXT_PUBLIC_REALTIME_URL ?? null };
  });
}

/* Meetings ------------------------------------------------------------------------------------------------- */

export const listMeetings = async (filter: unknown) => run((u) => svc.listMeetings(u, filter));
/** The meetings linked to a page or row, 10 at a time, for its Meetings list and the meeting_list block (visibility is the list's own rule). */
export const listPageMeetings = async (pageId: string, cursor?: string) => run(async (u) => ({ ...(await svc.listMeetings(u, { linkedPageId: pageId, limit: 10, cursor })), timeZone: (await workspaceMeta(u.workspaceId)).timeZone }));
export const listTeamspaceMeetings = async (teamspaceId: string, cursor?: string) => run((u) => svc.listMeetings(u, { teamspaceId, limit: 10, cursor }));
export const searchMeetings = async (q: string) => run((u) => svc.searchMeetings(u, q));
/** MT-19: a question answered from the meetings the person can open, with cited sources. */
export const askMeetings = async (input: unknown) => run(async (u) => (await throttle(u, "ask", 10), ask.askMeetings(u, input)));
export const getMeeting = async (id: string) => run((u) => svc.getMeeting(u, id));
/** "Since last time" on a planned meeting: read lazily by the page, never part of getMeeting. */
export const meetingBrief = async (id: string) => run((u) => brief.meetingBrief(u, id));
export const startMeeting = async (input: unknown) => run(async (u) => (await throttle(u, "create", 30), svc.startMeeting(u, input)), "/meetings");
export const regenerateJoinLink = async (id: string, platform?: PlatformId, customUrl?: string) => run(async (u) => { await throttle(u, "link", 10); const r = await link.regenerateLink(u, id, platform, customUrl); return r.ok ? { ok: true as const } : { ok: false as const, message: r.message }; }, "/meetings");
export const removeJoinLink = async (id: string) => run((u) => link.removeLink(u, id), "/meetings");
/** "Send invitation": emails every attendee the invitation from the organiser's own Gmail (planned Google Meet meetings). */
export const sendInvitation = async (id: string) => run(async (u) => (await throttle(u, "invite", 10), cal.sendInvitation(u, id)));
export const shareJoinLink = async (id: string) => run((u) => link.shareJoinLink(u, id));
export const startUpload = async (input: unknown) => run((u) => svc.startRecordingUpload(u, input), "/meetings");
export const completeUpload = async (recordingId: string) => run((u) => svc.completeRecordingUpload(u, recordingId), "/meetings");
/** MT-23 Polarein Notetaker: the meeting's switch, Retry and Remove. */
export const getNotetakerStack = async () => run(async (u) => (await import("./meetings/vexa-manager")).vexaStatus(u.workspaceId));
export const setNotetaker = async (id: string, on: boolean) => run((u) => nt.setMeetingNotetaker(u, id, on));
export const retryNotetaker = async (id: string) => run(async (u) => (await throttle(u, "notetaker", 10), nt.retryNotetaker(u, id)));
export const removeNotetaker = async (id: string) => run((u) => nt.removeNotetaker(u, id));
export const pauseMeeting = async (id: string) => run((u) => svc.pauseMeeting(u, id));
export const resumeMeeting = async (id: string) => run((u) => svc.resumeMeeting(u, id));
export const stopMeeting = async (id: string, pending?: boolean) => run((u) => svc.stopMeeting(u, id, "user", { pending: pending === true }), "/meetings");
/** "Recover recording": after the saved pieces were re-sent, closes the meeting the closed tab left open. */
export const recoverInterruptedMeeting = async (id: string) => run((u) => svc.recoverInterruptedMeeting(u, id), "/meetings");
export const reportGap = async (recordingId: string, gap: { channel: string; startMs: number; endMs: number; reason: string }) => run((u) => svc.reportCaptureGap(u, recordingId, gap));
export const updateMeetingDetails = async (id: string, patch: unknown) => run((u) => svc.updateMeetingDetails(u, id, patch), "/meetings");
export const setMeetingAttendees = async (id: string, list: unknown) => run((u) => svc.setMeetingAttendees(u, id, list));
export const assignSpeaker = async (id: string, label: string, attendeeId: string | null) => run((u) => svc.assignSpeaker(u, id, label, attendeeId));
export const assignSpeakerByName = async (id: string, label: string, name: string) => run((u) => svc.assignSpeakerByName(u, id, label, name));
export const deleteMeeting = async (id: string) => run((u) => svc.deleteMeeting(u, id), "/meetings");
export const restoreMeeting = async (id: string) => run((u) => svc.restoreMeeting(u, id), "/meetings");
export const deleteMeetingForever = async (id: string) => run((u) => svc.deleteMeetingForever(u, id), "/meetings");
export const scheduleMeeting = async (input: unknown) => run(async (u) => (await throttle(u, "create", 30), svc.scheduleMeeting(u, input)), "/meetings");
export const cancelMeeting = async (id: string) => run((u) => svc.cancelMeeting(u, id), "/meetings");
export const beginScheduledMeeting = async (id: string, input: unknown) => run((u) => svc.beginScheduledMeeting(u, id, input), "/meetings");
/** Who gains and who loses access if the meeting moves (for the confirm dialog), then the move itself. Owner only. */
export const previewMoveMeeting = async (id: string, input: unknown) => run((u) => ctxs.previewMoveContext(u, id, input));
export const moveMeeting = async (id: string, input: unknown) => run((u) => ctxs.moveMeetingContext(u, id, input), "/meetings");
export const takeOverMeeting = async (id: string) => run((u) => svc.takeOverMeeting(u, id));

/* People, sharing and invitations (phase C) -------------------------------------------------------------------- */

// 7.6: a guest gets no directory of people, groups or teamspaces, and no workspace templates.
export const getPickerData = async () => run(async (u) => (isClient(u) ? ({ people: [], teamspaces: [], canShareWithClients: false, clientMaxLevel: "view" } as Awaited<ReturnType<typeof people.pickerData>>) : people.pickerData(u)));
export const addAttendees = async (id: string, input: unknown) => run((u) => people.addAttendees(u, id, input));
export const removeAttendee = async (id: string, attendeeId: string) => run(async (u) => (await people.removeAttendee(u, id, attendeeId), true));
export const setAttendeeRole = async (id: string, attendeeId: string, role: string) => run(async (u) => (await people.setAttendeeRole(u, id, attendeeId, role), true));
export const respondRsvp = async (id: string, rsvp: string) => run((u) => people.respondRsvp(u, id, rsvp), "/inbox");
export const transferOwnership = async (id: string, toUserId: string) => run(async (u) => (await people.transferOwnership(u, id, toUserId), true), "/meetings");
export const inviteClient = async (id: string, input: unknown) => run(async (u) => (await throttle(u, "invite", 10), people.inviteClient(u, id, input)));
export const getSharing = async (id: string) => run((u) => sharing.getSharing(u, id));
export const getShareTargets = async () => run(async (u) => (isClient(u) ? { groups: [], teamspaces: [] } : sharing.shareTargets(u)));
export const shareMeeting = async (id: string, input: unknown) =>
  run(async (u) => {
    if ((input as { emails?: unknown[] } | null)?.emails?.length) await throttle(u, "invite", 10); // may make guest accounts
    return sharing.shareMeeting(u, id, input);
  });
export const updateShare = async (id: string, shareId: string, patch: unknown) => run(async (u) => (await sharing.updateShare(u, id, shareId, patch), true));
export const removeShare = async (id: string, shareId: string) => run(async (u) => (await sharing.removeShare(u, id, shareId), true));
export const previewAsClient = async (id: string, scope: unknown) => run((u) => sharing.previewAsClient(u, id, scope));
/** Drop the join link on people, or Share link to…: an in-app note each. Returns needsAdd until the caller confirms adding them. */
export const shareLinkTo = async (id: string, userIds: string[], addMissing = false) => run(async (u) => (await throttle(u, "notify", 20), link.shareLinkTo(u, id, userIds, { addMissing })));
/** Opt-in "Email the link", only when the organisation has email set up (Settings, Email). */
export const emailJoinLink = async (id: string, userIds: string[], invite = false) =>
  run(async (u) => {
    await throttle(u, "email", 5);
    const { emailConfig, emailReady, deliver, sentLastHour } = await import("./mailer");
    const { headers } = await import("next/headers");
    const cfg = await emailConfig(u.workspaceId);
    const h = await headers();
    const baseUrl = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host") ?? "localhost:3000"}`;
    return link.emailLinkTo(u, id, userIds, { ready: emailReady(cfg), mode: cfg.mode, baseUrl, send: (mails, meta) => deliver(cfg, mails, meta), sentLastHour: () => sentLastHour(u.id) }, { invite });
  });
export const emailReadyState = async () =>
  run(async (u) => {
    const { emailConfig, emailReady } = await import("./mailer");
    const cfg = await emailConfig(u.workspaceId);
    return { ready: emailReady(cfg) && (cfg.mode === "smtp" || cfg.mode === "log"), mode: cfg.mode };
  });

/* Transcript ----------------------------------------------------------------------------------------------- */

export const getTranscript = async (id: string, opts: { afterMs?: number; hidden?: boolean } = {}) => run((u) => svc.getTranscript(u, id, opts));
export const editSegment = async (segmentId: string, text: string) => run((u) => svc.editTranscriptSegment(u, segmentId, text));
export const revertSegment = async (segmentId: string) => run((u) => svc.revertTranscriptSegment(u, segmentId));

/* Notes ---------------------------------------------------------------------------------------------------- */

export const saveMyNotes = async (id: string, baseVersion: number, content: unknown) => run((u) => svc.saveMyNotes(u, id, baseVersion, content));
export const saveEnhancedNotes = async (id: string, content: unknown) => run((u) => svc.saveEnhancedNotes(u, id, content));
export const keepAiBlocks = async (id: string, ids: string[] | "all") => run((u) => svc.keepAiBlocks(u, id, ids));
export const removeAiBlocks = async (id: string, ids: string[] | "all") => run((u) => svc.removeAiBlocks(u, id, ids));
export const setNotesView = async (id: string, view: "enhanced" | "original") => run((u) => svc.setNotesView(u, id, view));
export const enhanceNotes = async (id: string) => run(async (u) => (await throttle(u, "ai", 10), sum.requestEnhance(u, id)));

/* Summary and action items ----------------------------------------------------------------------------------- */

export const requestSummary = async (id: string, trigger: "regenerate" | "retry", noteKind?: string | null, language?: "en" | "hi") => run(async (u) => (await throttle(u, "ai", 10), sum.requestSummary(u, id, trigger === "retry" ? "retry" : "regenerate", u.id, noteKind, language)));
export const copySummaryToPage = async (id: string, pageId?: string | null) => run((u) => sum.copySummaryToPage(u, id, pageId));
/** The notes as a Google Doc in the person's own Drive (src/server/google/notes-doc.ts). `transcript`: they asked for it in the file. */
export const exportNotesToGoogleDoc = async (id: string, transcript?: boolean) =>
  run(async (u) => (await throttle(u, "gdoc", 10), (await import("./google/notes-doc")).exportToGoogleDoc(u, id, { transcript: transcript === true, baseUrl: process.env.APP_URL || null })));
export const listActionItems = async (id: string) => run((u) => sum.listActionItems(u, id));
export const addActionItem = async (id: string, input: unknown) => run((u) => sum.addActionItem(u, id, input));
export const updateActionItem = async (itemId: string, patch: unknown) => run((u) => sum.updateActionItem(u, itemId, patch));
export const setActionDone = async (itemId: string, done: boolean) => run((u) => sum.setActionDone(u, itemId, done));
export const sendActionItems = async (id: string, itemIds: string[], targetId: string) => run((u) => sum.sendActionItems(u, id, itemIds, targetId));
/* Action items to each teamspace's task table (phase D) */
export const reviewActionItems = async (id: string) => run((u) => tasks.reviewActionItems(u, id));
export const confirmActionItems = async (id: string, input: unknown) => run((u) => tasks.confirmActionItems(u, id, input), "/meetings");
export const setTaskTable = async (teamspaceId: string, tableId: string | null) => run(async (u) => (await tasks.setTaskTable(u, teamspaceId, tableId), true));
export const teamspaceTables = async (teamspaceId: string) => run((u) => tasks.listTeamspaceTables(u, teamspaceId));
export const acceptSuggestion = async (itemId: string) => run((u) => tasks.acceptSuggestion(u, itemId), "/inbox");
export const dismissSuggestion = async (itemId: string) => run(async (u) => (await tasks.dismissSuggestion(u, itemId), true), "/inbox");
export const listTaskTargets = async (meetingId?: string) =>
  run(async (u) => ({ targets: await sum.listTaskTargets(u), defaultId: meetingId ? await sum.defaultTargetId(meetingId, u.workspaceId) : null }));
export const tableFields = async (tableId: string) => run((u) => sum.tableFields(u, tableId));
export const saveTaskTarget = async (input: unknown) => run((u) => sum.saveTaskTarget(u, input));
export const deleteTaskTarget = async (id: string) => run((u) => sum.deleteTaskTarget(u, id));

/* Templates ----------------------------------------------------------------------------------------------- */

export const listMeetingTemplates = async () => run(async (u) => (isClient(u) ? [] : tpl.listMeetingTemplates(u)));
export const createMeetingTemplate = async (input: unknown) => run((u) => tpl.createMeetingTemplate(u, input));
export const updateMeetingTemplate = async (id: string, patch: unknown) => run((u) => tpl.updateMeetingTemplate(u, id, patch));
export const duplicateMeetingTemplate = async (id: string) => run((u) => tpl.duplicateMeetingTemplate(u, id));
export const moveMeetingTemplate = async (id: string, beforeId: string | null, afterId: string | null) => run((u) => tpl.moveMeetingTemplate(u, id, beforeId, afterId));
export const deleteMeetingTemplate = async (id: string) => run((u) => tpl.deleteMeetingTemplate(u, id));

/* Settings, audio, sharing, voice ----------------------------------------------------------------------------- */

export const getMeetingSettings = async () => run((u) => admin.getMeetingSettings(u));
export const updateMeetingSettings = async (patch: Partial<MeetingSettings>) => run((u) => admin.updateMeetingSettings(u, patch), "/settings/organisation/meetings");
export const testSpeechEngine = async () =>
  run(async (u) => {
    const { canManageOrg } = await import("@/lib/org");
    if (!canManageOrg(u.role)) throw new MeetingError("FORBIDDEN", "Only organisation owners and admins can run this test.");
    return (await import("../../server/stt/health")).speechTest();
  });
export const listAudioDue = async () => run((u) => admin.listAudioDue(u));
export const confirmAudioDeletion = async (recordingIds: string[]) => run((u) => admin.confirmAudioDeletion(u, recordingIds));
export const extendAudioRetention = async (recordingId: string, days: number) => run((u) => admin.extendAudioRetention(u, recordingId, days));
export const deleteAudioNow = async (recordingId: string) => run((u) => admin.deleteAudioNow(u, recordingId));
export const getVoiceProfile = async () => run((u) => admin.getVoiceProfile(u));
export const deleteVoiceProfile = async () => run((u) => admin.deleteVoiceProfile(u));
