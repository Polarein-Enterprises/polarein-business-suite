/*
 * 7.3 MT-23 Polarein Notetaker, server side: the scheduler tick (run by server/meetings-worker.ts every 15 s), the
 * bot's lines into the meeting's transcript, and the person's actions (switch, Retry, Remove). The bot service is behind
 * notetaker-bot.ts. Spec: docs/spec/7.3.md "MT-23". State is meetings.options.nt (lib/meetings/notetaker.ts).
 * A meeting the bot took from "scheduled" is recorded by the bot: with a live transcript PBS gets its lines, without one its
 * sound after the call (collect);
 * a meeting someone already records in the browser only gets the bot's presence, never a second transcript.
 * Never logs transcript text.
 */
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { labelFor, splitLong, wordCount } from "../../lib/meetings/transcript";
import { AUDIO_WAIT_MS, botConfigured, botConsentText, dueForDispatch, LEAVE_FOR_MS, LOOKBACK_MS, MAX_AUTO_TRIES, noBotReason, overdue, readNt, RETRY_MS, type Nt, type NtState } from "../../lib/meetings/notetaker";
import { db, schema } from "../db";
import { MeetingError, notify, orgStaying, requireMeeting, workspaceMeta } from "./core";
import { vexaBlocking, vexaTick } from "./vexa-manager";
import { botAdapter, BotUnavailable, type BotLine } from "./notetaker-bot";
import { appendTranscriptSegments, heartbeatMeeting, openRecording, providerFor, stopMeeting } from "./service";

const { meetings, pages, recordings, meetingAttendees, transcripts, transcriptSegments } = schema;
type MeetingRow = typeof meetings.$inferSelect;

const nowIso = () => new Date().toISOString();

/** Reads the meeting row under lock, lets `fn` decide the new state (undefined: no change, null: clear), writes it. True if changed. */
async function mutate(id: string, fn: (m: MeetingRow, nt: Nt | null) => Nt | null | undefined, opts: { options?: (o: Record<string, unknown>) => Record<string, unknown> } = {}) {
  return db.transaction(async (tx) => {
    const [m] = await tx.select().from(meetings).where(eq(meetings.id, id)).for("update");
    if (!m) return false;
    const next = fn(m, readNt(m.options));
    if (next === undefined && !opts.options) return false;
    let options = { ...m.options } as Record<string, unknown>;
    if (next === null) delete options.nt;
    else if (next) options.nt = next;
    if (opts.options) options = opts.options(options);
    await tx.update(meetings).set({ options, updatedAt: new Date() }).where(eq(meetings.id, id));
    return true;
  });
}

const audit = (m: Pick<MeetingRow, "id" | "workspaceId">, actorId: string | null, action: string, detail: Record<string, unknown> = {}) =>
  db.insert(schema.auditLog).values({ workspaceId: m.workspaceId, actorId, pageId: m.id, action, detail }).catch(() => undefined);

/** A meeting is over and the bot's sound of it is still out: the scheduler then looks every few seconds, not every 15. */
export async function soundOwed(): Promise<boolean> {
  if (!botConfigured()) return false;
  const [row] = await db.select({ id: meetings.id }).from(meetings).where(and(eq(meetings.status, "processing"), sql`jsonb_path_exists(${meetings.options}, '$.nt.audio[*] ? (!exists(@.stored) || @.stored == false)')`)).limit(1);
  return Boolean(row);
}

/* Scheduler ------------------------------------------------------------------------------------------------ */

/** One pass: send bots that are due, then look after the ones in or heading for a call. Returns what it did (for tests). */
/** workspaceId: only that workspace's meetings (tests); the real worker passes none. */
export async function notetakerTick(now = new Date(), workspaceId?: string) {
  const out = { dispatched: 0, polled: 0 };
  if (!botConfigured()) return out; // no bot service on this server: nothing to send or follow, and nothing written
  await vexaTick(now, {}, workspaceId).catch((e) => console.error("[vexa]", e instanceof Error ? e.message : e)); // switches the Vexa stack on or off (VEXA_AUTO=1)
  const settings = new Map<string, Awaited<ReturnType<typeof workspaceMeta>>["settings"]>();
  const settingsOf = async (ws: string) => settings.get(ws) ?? (settings.set(ws, (await workspaceMeta(ws)).settings), settings.get(ws)!);
  // Candidates: planned online meetings starting within a minute (or running) that are not over.
  const planned = await db
    .select({ m: meetings })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(eq(meetings.status, "scheduled"), eq(meetings.mode, "online"), sql`${meetings.joinUrl} is not null`, lte(meetings.heldAt, new Date(now.getTime() + 60_000)), sql`coalesce(${meetings.scheduledEnd}, ${meetings.heldAt} + interval '1 hour') > ${now.toISOString()}::timestamptz`, isNull(pages.deletedAt), orgStaying, workspaceId ? eq(meetings.workspaceId, workspaceId) : undefined));
  for (const { m } of planned) {
    if (vexaBlocking()) break; // the stack is still starting: a join now would fail for good, so wait for the next tick
    if (!dueForDispatch(now, m, await settingsOf(m.workspaceId))) continue;
    if (await dispatch(m, (await settingsOf(m.workspaceId)).notetakerName, now)) out.dispatched++;
  }
  const active = await db
    .select({ m: meetings, gone: sql<boolean>`${pages.deletedAt} is not null or not ${orgStaying}` })
    .from(meetings)
    .innerJoin(pages, eq(pages.id, meetings.id))
    .where(and(sql`(${meetings.options} #>> '{nt,state}' in ('requested', 'lobby', 'in_call') or ${meetings.options} #> '{nt,audio,0}' is not null)`, workspaceId ? eq(meetings.workspaceId, workspaceId) : undefined));
  for (const { m, gone } of active) {
    await follow(m, Boolean(gone), (await settingsOf(m.workspaceId)).notetakerName, now).catch((e) => console.error("[notetaker]", m.id, e instanceof Error ? e.message : e));
    out.polled++;
  }
  return out;
}

/** Sends the bot: the state goes to "requested" first (so two workers never both send), then the service is called. */
export async function dispatch(m: MeetingRow, name: string, now = new Date(), opts: { manual?: boolean } = {}) {
  const claimed = await mutate(m.id, (cur, nt) => {
    if (nt && !["failed", "left", "removed", "skipped"].includes(nt.state)) return undefined; // already on its way
    if (!opts.manual && cur.status !== "scheduled") return undefined;
    // The notice: the bot's name in the participant list. PBS keeps the time it was announced.
    return { state: "requested", since: now.toISOString(), attempts: opts.manual ? 1 : (nt?.attempts ?? 0) + 1, announcedAt: now.toISOString(), name, capture: nt?.capture, speakers: nt?.speakers, audio: nt?.audio };
  });
  if (!claimed) return false;
  await audit(m, null, "notetaker.join", { name, manual: Boolean(opts.manual) });
  const language = m.language;
  try {
    const ref = await botAdapter().join({ meetingUrl: m.joinUrl!, platform: m.platform, name, language });
    await mutate(m.id, (_c, nt) => (nt && nt.state === "requested" ? { ...nt, ref } : undefined));
  } catch (e) {
    await fail(m.id, e, now);
  }
  return true;
}

/** A failed join: tried again a minute later, up to MAX_AUTO_TRIES; a service that isn't set up is not retried by itself. */
async function fail(id: string, e: unknown, now: Date) {
  const unavailable = e instanceof BotUnavailable;
  const msg = (e instanceof Error ? e.message : "The notetaker couldn't join.").slice(0, 300);
  await mutate(id, (_c, nt) => {
    if (!nt) return undefined;
    const attempts = unavailable ? MAX_AUTO_TRIES : nt.attempts;
    return { ...nt, state: "failed" as const, error: msg, attempts, retryAt: attempts < MAX_AUTO_TRIES ? new Date(now.getTime() + RETRY_MS).toISOString() : undefined, since: now.toISOString() };
  });
}

/** One last look before the bot is no longer followed (Stop, Remove): what was said since the last tick would be lost. */
export async function lastLines(meetingId: string) {
  const [m] = await db.select().from(meetings).where(and(eq(meetings.id, meetingId), orgStaying));
  const nt = m && readNt(m.options);
  if (!nt?.ref || !nt.capture || nt.state !== "in_call") return;
  const poll = await botAdapter().poll(nt.ref, Math.max(0, (nt.cursorMs ?? 0) - LOOKBACK_MS), nt.name ?? "").catch(() => null);
  if (poll) await ingest(m, nt, poll.lines);
}

/** Looks after one bot: its state, the meeting it belongs to, the lines it has heard. */
async function follow(m: MeetingRow, trashed: boolean, name: string, now: Date) {
  let nt = readNt(m.options);
  if (!nt) return;
  if (nt.audio?.length) nt = await collect(m, nt, trashed, now);
  if (!["requested", "lobby", "in_call"].includes(nt.state)) return;
  const live = ["scheduled", "recording", "paused"].includes(m.status) && !trashed;
  if (!nt.ref) {
    // The join call never came back (the process stopped between claiming and calling): start over.
    if (now.getTime() - Date.parse(nt.since) > 2 * 60_000) await fail(m.id, new Error("The join request got lost. Try again."), now);
    return;
  }
  const ref = nt.ref;
  const leave = async (state: NtState, error?: string) => {
    try {
      await botAdapter().leave(ref);
    } catch {
      // Still in the call, as far as PBS knows: the state stays, so the next tick asks again.
      if (!nt.leavingSince) return void (await mutate(m.id, (_c, cur) => (cur ? { ...cur, leavingSince: now.toISOString() } : undefined)));
      if (now.getTime() - Date.parse(nt.leavingSince) < LEAVE_FOR_MS) return;
      state = "failed";
      error = "The notetaker may still be in the call: its service did not answer when PBS asked it to leave. Remove it in the call itself.";
    }
    await mutate(m.id, (_c, cur) => (cur ? { ...cur, state, error, since: nowIso(), retryAt: undefined, leavingSince: undefined, attempts: state === "failed" ? MAX_AUTO_TRIES : cur.attempts } : undefined));
  };
  // The meeting was cancelled, trashed or stopped by a person, or it ran long past its end without the bot being let in.
  if (!live) {
    if (!trashed) await lastLines(m.id);
    return leave("left");
  }
  if (nt.state !== "in_call" && overdue(now, m)) return leave("failed", "The meeting ended before the notetaker was let in.");

  const poll = await botAdapter().poll(ref, Math.max(0, (nt.cursorMs ?? 0) - LOOKBACK_MS), nt.name ?? name).catch(() => null);
  if (!poll) return; // the service is busy; the next tick asks again
  const { bot, lines } = poll;

  if (bot.state === "joining") return;
  if (bot.state === "lobby") return void (await mutate(m.id, (_c, cur) => (cur && cur.state !== "lobby" ? { ...cur, state: "lobby", since: nowIso(), error: undefined } : undefined)));

  let cur = nt;
  if (bot.state === "active" || lines.length || nt.state === "in_call") {
    cur = await enterCall(m, nt, now);
    await ingest(m, cur, lines);
    await heartbeatMeeting(m.id);
  }
  if (bot.state === "active") return;
  // The bot left (everyone else left, or the meeting ended) or failed.
  const captured = cur.capture;
  if (bot.state === "left") {
    // The call really ended (the bot was told so, or was left alone): stop now, whatever the planned end said. Notes are queued by stopMeeting.
    if (captured) {
      const r = await stopMeeting(null, m.id, "user").catch((e) => (console.error("[notetaker] stop", e instanceof Error ? e.message : e), null));
      if (r && "already" in r && !r.already && !r.notRecorded)
        await notify(db, { workspaceId: m.workspaceId, userIds: [m.ownerUserId], actorId: null, meetingId: m.id, sourceId: `meeting-ended:${m.id}`, subject: (t) => t("ended") }).catch(() => undefined);
    }
    return void (await mutate(m.id, (_c, c) => (c ? { ...c, state: "left", since: nowIso(), error: undefined } : undefined)));
  }
  await mutate(m.id, (_c, c) => (c ? { ...c, state: "failed", error: bot.reason ?? "The notetaker couldn't join.", since: nowIso(), retryAt: c.state === "in_call" || c.capture ? undefined : c.attempts < MAX_AUTO_TRIES ? new Date(now.getTime() + RETRY_MS).toISOString() : undefined } : undefined));
}

/**
 * Takes over the sound of calls the bot has left (no live transcript): it becomes the meeting's recording, the bot
 * service deletes its copy, and the recording is closed as soon as nothing is owed any more.
 */
async function collect(m: MeetingRow, nt: Nt, trashed: boolean, now: Date): Promise<Nt> {
  const { storeBotAudio, giveUp } = await import("./jobs");
  let audio = nt.audio!;
  const save = async (next: typeof audio) => {
    audio = next;
    await mutate(m.id, (_c, cur) => (cur ? { ...cur, audio: next } : undefined));
  };
  const set = (id: number, v: Partial<(typeof audio)[number]>) => save(audio.map((x) => (x.id === id ? { ...x, ...v } : x)));
  let lost = false;
  for (const a of nt.audio!) {
    if (a.id === nt.ref?.audioId && ["requested", "lobby", "in_call"].includes(nt.state)) continue; // still in that call
    const waited = now.getTime() - Date.parse(a.askedAt ?? now.toISOString());
    if (!a.askedAt) await set(a.id, { askedAt: now.toISOString() });
    if (!a.stored && !trashed) {
      try {
        // A bot that crashed never closes its recording: after three minutes what there is, is taken.
        const got = await botAdapter().audio?.(a.id, waited > 3 * 60_000);
        // Without the names the voices are only numbered; the sound is worth having either way.
        const spoke = got ? await (botAdapter().spoke?.(a.id, nt.name ?? "") ?? Promise.resolve([])).catch(() => []) : [];
        const chat = got ? await (botAdapter().chat?.(a.id) ?? Promise.resolve([])).catch(() => []) : [];
        if (got) await storeBotAudio(m.id, a.offsetMs, got, spoke, chat);
        else if (waited < AUDIO_WAIT_MS) continue;
        else lost = true;
      } catch (e) {
        console.warn("[notetaker] sound:", m.id, e instanceof Error ? e.message.slice(0, 300) : e);
        if (waited < AUDIO_WAIT_MS) continue;
        lost = true;
      }
      await set(a.id, { stored: true });
    }
    const gone = await (botAdapter().forgetAudio?.(a.id) ?? Promise.resolve()).then(() => true, () => false);
    if (gone || waited > 24 * 3600_000) await save(audio.filter((x) => x.id !== a.id));
  }
  if (audio.every((a) => a.stored) && nt.audio!.some((a) => !a.stored) && !trashed) {
    const [rec] = await db.select({ id: recordings.id, pieces: sql<number>`(select count(*)::int from recording_chunks c where c.recording_id = ${recordings.id})` }).from(recordings).where(and(eq(recordings.meetingId, m.id), eq(recordings.status, "finalizing"))).limit(1);
    // The meeting is over and nothing is owed: no more waiting.
    const job = rec && and(eq(schema.meetingJobs.dedupeKey, `finalize:${rec.id}`), eq(schema.meetingJobs.status, "queued"));
    if (rec && lost && !rec.pieces) {
      await db.delete(schema.meetingJobs).where(job);
      await giveUp(rec.id, "The notetaker's recording of the call couldn't be read.");
    } else if (rec) await db.update(schema.meetingJobs).set({ runAt: new Date() }).where(job);
  }
  return { ...nt, audio };
}

/** The bot is in the call: first time, it takes the meeting from "scheduled" and opens the transcript. */
async function enterCall(m: MeetingRow, nt: Nt, now: Date): Promise<Nt> {
  if (nt.state === "in_call") return nt;
  let capture = nt.capture;
  let offsetMs = nt.offsetMs;
  if (m.status === "scheduled") {
    const provider = await providerFor(m.workspaceId);
    const { settings } = await workspaceMeta(m.workspaceId);
    const took = await db.transaction(async (tx) => {
      const moved = await tx
        .update(meetings)
        .set({ status: "recording", startedAt: now, heldAt: now, lastHeartbeatAt: now, consentAckBy: m.ownerUserId, consentAckAt: now, consentVersion: settings.consentVersion, consentText: botConsentText(nt.name ?? settings.notetakerName), updatedAt: now })
        .where(and(eq(meetings.id, m.id), eq(meetings.status, "scheduled")))
        .returning({ id: meetings.id });
      if (!moved.length) return false;
      await openRecording(tx, m.id, { mode: "online", language: m.language, provider, now, clientInfo: { source: "notetaker" }, bot: true });
      return true;
    });
    capture = took;
    offsetMs = 0;
  } else if (capture === undefined) capture = false; // someone already records this meeting: presence only
  if (capture && offsetMs === undefined) {
    // A second session (Retry mid-meeting): its clock starts at 0, the recording's does not.
    const [rec] = await db.select({ startedAt: recordings.startedAt }).from(recordings).where(eq(recordings.meetingId, m.id)).limit(1);
    offsetMs = rec ? Math.max(0, now.getTime() - rec.startedAt.getTime()) : 0;
  }
  // A bot that is only present (someone else records) has its sound deleted, never used.
  const audio = nt.ref?.audioId === undefined ? nt.audio : [...(nt.audio ?? []), { id: nt.ref.audioId, offsetMs: offsetMs ?? 0, stored: !capture }];
  const next: Nt = { ...nt, audio, state: "in_call", capture, offsetMs, cursorMs: nt.cursorMs ?? 0, since: nowIso(), error: undefined, retryAt: undefined };
  await mutate(m.id, (_c, cur) => (cur ? next : undefined));
  return next;
}

/* Lines into the transcript ---------------------------------------------------------------------------------- */

/**
 * Saves the bot's confirmed lines on the "tab" channel (everyone else in the call), speakers named after the call's
 * own display names: a name that matches an attendee names that attendee's label, others become outside attendees.
 * The same lines come again and again: one already stored is left alone, one the service has since corrected replaces it.
 */
export async function ingest(m: Pick<MeetingRow, "id" | "ownerUserId" | "workspaceId">, nt: Nt, lines: BotLine[]) {
  if (!nt.capture || !lines.length) return;
  if (nt.ref?.audioId !== undefined) return; // a bot that records has placeholders here ("voice 12"), not words
  const [rec] = await db.select({ id: recordings.id }).from(recordings).where(and(eq(recordings.meetingId, m.id), sql`${recordings.kind} <> 'upload'`)).limit(1);
  if (!rec) return;
  const speakers = { ...(nt.speakers ?? {}) };
  for (const name of new Set(lines.map((l) => l.speaker).filter(Boolean))) if (!speakers[name]) speakers[name] = await labelSpeaker(m, name, `speaker_${Object.keys(speakers).length + 1}`);
  const offsetMs = nt.offsetMs ?? 0;
  const fresh = await unstored(m.id, rec.id, offsetMs, lines.map((l) => ({ startMs: Math.round(l.startMs), endMs: Math.round(Math.max(l.endMs, l.startMs + 1)), text: l.text.trim(), speaker: l.speaker ? speakers[l.speaker] : undefined, language: l.language })));
  if (fresh.length) await appendTranscriptSegments(m.id, rec.id, "tab", fresh, "live", { mode: "online", offsetMs });
  const cursorMs = Math.max(nt.cursorMs ?? 0, ...lines.map((l) => l.startMs));
  await mutate(m.id, (_c, cur) => (cur ? { ...cur, speakers, cursorMs } : undefined));
}

type Line = { startMs: number; endMs: number; text: string; speaker?: string; language?: string };
/** Two people can start in the same millisecond, and one start holds one line: the later one is moved by up to this much. */
const NUDGE_MS = 9;

/** The lines to add. A stored line that was corrected is taken out first; its new text is among them. */
async function unstored(meetingId: string, recordingId: string, offsetMs: number, lines: Line[]): Promise<Line[]> {
  const [t] = await db.select({ id: transcripts.id }).from(transcripts).where(eq(transcripts.meetingId, meetingId));
  if (!t) return [];
  const from = offsetMs + Math.min(...lines.map((l) => l.startMs));
  const stored = await db.select().from(transcriptSegments).where(and(eq(transcriptSegments.recordingId, recordingId), eq(transcriptSegments.channel, "tab"), gte(transcriptSegments.startMs, from))).orderBy(transcriptSegments.startMs);
  const claimed = new Set<string>();
  const taken = new Set(stored.map((r) => r.startMs));
  const stale: typeof stored = [];
  const out: Line[] = [];
  const nobody = labelFor("tab", "online", undefined);
  for (const l of lines) {
    const label = labelFor("tab", "online", l.speaker);
    const pieces = splitLong({ ...l }).map((p) => p.text.slice(0, 4000));
    const near = stored.filter((r) => !claimed.has(r.id) && r.startMs - offsetMs - l.startMs >= 0 && r.startMs - offsetMs - l.startMs <= NUDGE_MS);
    // The same person's line, or (the service names a speaker late) an unnamed one or the same words.
    const first = near.find((r) => r.speakerLabel === label) ?? near.find((r) => r.speakerLabel === nobody || label === nobody || r.text === pieces[0]);
    if (!first) {
      let startMs = l.startMs;
      while (taken.has(startMs + offsetMs)) startMs++;
      taken.add(startMs + offsetMs);
      out.push({ ...l, startMs, endMs: Math.max(l.endMs, startMs + 1) });
      continue;
    }
    // A long line was stored as several rows, each starting where the one before it ends.
    const chain = [first];
    for (let next; (pieces.length > 1 || chain.at(-1)!.text.length > 200) && (next = stored.find((r) => r.speakerLabel === first.speakerLabel && !chain.includes(r) && r.startMs === chain.at(-1)!.endMs)); ) chain.push(next);
    chain.forEach((r) => claimed.add(r.id));
    const who = label === nobody ? first.speakerLabel : label;
    const same = who === first.speakerLabel && chain.map((r) => r.text).join(" ") === pieces.join(" ");
    if (same || chain.some((r) => r.editedBy)) continue; // a person's own correction stays
    stale.push(...chain);
    out.push({ ...l, startMs: first.startMs - offsetMs, endMs: Math.max(l.endMs, first.startMs - offsetMs + 1), speaker: who === nobody ? undefined : who });
  }
  if (stale.length)
    await db.transaction(async (tx) => {
      await tx.delete(transcriptSegments).where(inArray(transcriptSegments.id, stale.map((r) => r.id)));
      await tx
        .update(transcripts)
        .set({ segmentCount: sql`${transcripts.segmentCount} - ${stale.length}`, wordCount: sql`${transcripts.wordCount} - ${stale.reduce((n, r) => n + wordCount(r.text), 0)}` })
        .where(eq(transcripts.id, t.id));
    });
  return out;
}

/** Gives a call speaker a transcript label and an attendee to carry it (an existing one with that name, else a new outside one). */
export async function labelSpeaker(m: Pick<MeetingRow, "id" | "ownerUserId">, name: string, label: string) {
  const people = await db.select({ id: meetingAttendees.id, name: meetingAttendees.displayName, label: meetingAttendees.speakerLabel }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, m.id));
  const hit = people.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (hit?.label) return hit.label; // already named (by a person or an earlier session)
  if (hit) await db.update(meetingAttendees).set({ speakerLabel: label, updatedAt: new Date() }).where(eq(meetingAttendees.id, hit.id));
  else await db.insert(meetingAttendees).values({ meetingId: m.id, displayName: name.slice(0, 80), isExternal: true, speakerLabel: label, invitedVia: "none", addedBy: m.ownerUserId });
  return label;
}

/* People's actions ------------------------------------------------------------------------------------------- */

const OVER = "This meeting is over; the notetaker can't join it.";
async function editable(user: Parameters<typeof requireMeeting>[0], id: string) {
  const a = await requireMeeting(user, id, "edit");
  if (!["scheduled", "recording", "paused"].includes(a.meeting.status)) throw new MeetingError("CONFLICT", OVER);
  return a.meeting;
}

/** The per-meeting switch. Off removes a bot that is waiting or in the call; on again lets the scheduler send one. */
export async function setMeetingNotetaker(user: Parameters<typeof requireMeeting>[0], id: string, on: boolean) {
  const m = await editable(user, id);
  if (!on) await leaveNow(m);
  await mutate(id, (_c, nt) => (on && nt && !nt.audio?.length && ["removed", "skipped"].includes(nt.state) ? null : !on && nt && ["requested", "lobby", "in_call"].includes(nt.state) ? { ...nt, state: "removed", since: nowIso() } : undefined), { options: (o) => ({ ...o, notetaker: on }) });
  await audit(m, user.id, on ? "notetaker.on" : "notetaker.off");
}

async function leaveNow(m: MeetingRow) {
  const nt = readNt(m.options);
  if (!nt?.ref || !["requested", "lobby", "in_call"].includes(nt.state)) return;
  await lastLines(m.id);
  try {
    await botAdapter().leave(nt.ref);
  } catch {
    throw new MeetingError("CONFLICT", "Couldn't reach the notetaker service to remove it. Try again.");
  }
}

/** "Remove notetaker": the bot leaves now; the meeting keeps what it already heard. */
export async function removeNotetaker(user: Parameters<typeof requireMeeting>[0], id: string) {
  const m = await editable(user, id);
  const nt = readNt(m.options);
  if (!nt || !["requested", "lobby", "in_call"].includes(nt.state)) throw new MeetingError("CONFLICT", "The notetaker isn't in this call.");
  await leaveNow(m);
  await mutate(id, (_c, cur) => (cur ? { ...cur, state: "removed", error: undefined, since: nowIso() } : undefined));
  await audit(m, user.id, "notetaker.remove");
}

/** "Retry": sends a bot now, whatever the start time. The meeting's switch goes on if it was off. */
export async function retryNotetaker(user: Parameters<typeof requireMeeting>[0], id: string) {
  const m = await editable(user, id);
  const { settings } = await workspaceMeta(m.workspaceId);
  const why = noBotReason({ ...m, options: { ...m.options, notetaker: true } }, settings);
  if (why) throw new MeetingError("VALIDATION", why);
  await mutate(id, () => undefined, { options: (o) => ({ ...o, notetaker: true }) });
  const [fresh] = await db.select().from(meetings).where(eq(meetings.id, id));
  const nt = readNt(fresh.options);
  if (nt && ["requested", "lobby", "in_call"].includes(nt.state)) throw new MeetingError("CONFLICT", "The notetaker is already in this call.");
  await dispatch(fresh, settings.notetakerName, new Date(), { manual: true });
}


/** Start now with a link: sends the bot if the meeting wants one (switch, else org default) and this server has the bot service. Never throws for "no". */
export async function sendNow(meetingId: string, workspaceId: string) {
  if (!botConfigured()) return false;
  const { settings } = await workspaceMeta(workspaceId);
  const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  if (!m || noBotReason(m, settings)) return false;
  return dispatch(m, settings.notetakerName, new Date(), { manual: true });
}
