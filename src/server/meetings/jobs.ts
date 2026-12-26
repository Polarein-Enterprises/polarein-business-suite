/*
 * 7.3 background jobs (run by server/meetings-worker.ts): finalize a live recording, repair gaps from the safety
 * copy, transcribe an upload, the stale check, voice profiles. Audio work uses ffmpeg/ffprobe on PATH.
 * Never logs audio or transcript text.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { appendFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { promisify } from "node:util";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { BotChat } from "./notetaker-bot";
import { CHAT_MARK, mergeTurns, nameLines, placeOnto, type NamedTurn } from "../../lib/meetings/call-names";
import { liveTranscriptOn } from "../../lib/meetings/capture-rules";
import { readNt } from "../../lib/meetings/notetaker";
import { coverageHoles } from "../../lib/meetings/transcript";
import { db, schema } from "../db";
import type { FinalFile, RecordingChannel } from "../db/schema";
import { seal } from "../secret-box";
import { enqueue, notify, recordingDir, storageKey, storagePath, workspaceMeta } from "./core";
import { getSpeechProvider, knownProvider, SttError, type ProviderId, type SttSegment } from "./providers";
import { appendSegmentsIn, appendTranscriptSegments, extFor, finalizeTranscript, queueAfterTranscript, reportCaptureGap, stopMeeting } from "./service";
import { transcribeSides } from "./phone-sides";
import { RetryLater } from "./summary";
import { meetingVocabulary } from "./vocabulary";
import { alignLabels, assignProfiles, meanEmbedding, type Profile } from "../../../server/stt/cluster";
import { AHEAD_MS, aheadOn, aheadUntil, pieceReady, transcribeAhead } from "../../../server/stt/ahead";
import { embedFile, embedPcm, embeddingAvailable } from "../../../server/stt/sherpa";
import { fileLimitMs, wavPcm } from "../../../server/stt/whisper";

const { meetings, recordings, meetingSummaries, recordingChunks, recordingGaps, transcripts, pages, voiceProfiles, meetingAttendees } = schema;
const run = promisify(execFile);
// Uploaded audio is untrusted: -protocol_whitelist (an input option, so it comes before every -i) stops a crafted
// file's playlist/concat entries from making ffmpeg read other URLs or local protocols.
const SAFE_INPUT = ["-protocol_whitelist", "file,pipe"];
// A hung ffmpeg or ffprobe must not hold the job queue.
const LIMIT = () => ({ timeout: Number(process.env.PBS_FFMPEG_TIMEOUT_MS) || 15 * 60_000, killSignal: "SIGKILL" as const });
const ffmpeg = (args: string[]) => run(process.env.FFMPEG_PATH ?? "ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...SAFE_INPUT, ...args], { maxBuffer: 16 * 1024 * 1024, ...LIMIT() });

export async function probe(file: string): Promise<{ durationMs: number; hasVideo: boolean }> {
  const { stdout } = await run(process.env.FFPROBE_PATH ?? "ffprobe", ["-v", "error", ...SAFE_INPUT, "-show_entries", "format=duration:stream=codec_type", "-of", "json", file], LIMIT());
  const j = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
  let seconds = Number(j.format?.duration ?? 0);
  // A browser's recording (MediaRecorder webm) has no length in its header: the last audio packet tells it.
  if (!(seconds > 0) && j.streams?.some((s) => s.codec_type === "audio")) {
    const { stdout: packets } = await run(process.env.FFPROBE_PATH ?? "ffprobe", ["-v", "error", ...SAFE_INPUT, "-select_streams", "a:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file], { maxBuffer: 64 * 1024 * 1024, ...LIMIT() });
    seconds = packets.split("\n").reduce((max, l) => Math.max(max, parseFloat(l) || 0), 0);
  }
  return { durationMs: Math.round(seconds * 1000), hasVideo: Boolean(j.streams?.some((s) => s.codec_type === "video")) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sends a file to the provider's batch API and polls every second (the engine is this server's own), up to `maxMs`. */
async function transcribeFileWith(workspaceId: string, provider: ProviderId, filePath: string, language: "en" | "hi" | "hinglish", maxMs = 2 * 3600_000, diarize = true, vocabulary: string[] = [], expectedSpeakers?: number, meetingId?: string, files: { ahead?: string; turns?: string } = {}): Promise<SttSegment[]> {
  const p = await getSpeechProvider(workspaceId, knownProvider(provider));
  const { jobId } = await p.transcribeFile({ filePath, language, diarize, vocabulary, expectedSpeakers, ...files });
  const asked = Date.now();
  let shown = "";
  for (;;) {
    const r = await p.getFileResult(jobId);
    if (r.state === "done") return r.segments;
    if (r.state === "failed") throw r.error;
    // A long recording says how far it is (the meeting page shows it).
    if (meetingId && r.progress && r.progress !== shown) {
      shown = r.progress;
      await db.update(transcripts).set({ metrics: sql`${transcripts.metrics} || ${JSON.stringify({ progress: shown })}::jsonb`, updatedAt: new Date() }).where(eq(transcripts.meetingId, meetingId));
    }
    // The clock runs once the work has started, and a long recording gets longer (whisper says both).
    const until = r.queued ? Infinity : r.startedAt ? r.startedAt + fileLimitMs(r.durationMs ?? 0) : asked + maxMs;
    if (Date.now() >= until) break;
    await sleep(process.env.PBS_STT_POLL_MS ? Number(process.env.PBS_STT_POLL_MS) : 1000);
  }
  p.cancel?.(jobId); // or it would hold the engine while the retry queues behind it
  throw new SttError("timeout", "The speech service took too long.", true);
}

/* meetings.finalize ------------------------------------------------------------------------------------------- */

/**
 * Joins each channel's safety-copy pieces into one file (ffmpeg remux so the player can seek), records holes as
 * gaps (reason unknown), deletes the pieces, then queues gap repair (spec Stop logic 3, Recording logic 10).
 * The pieces' rows and files stay until the recording is ready: a piece sent again is known as a duplicate, a retry
 * joins the whole channel again, and one that arrives while joining makes the join run again.
 */
export async function finalizeRecording(recordingId: string) {
  while (!(await joinPieces(recordingId)));
}

/**
 * The sound of a call the Polarein Notetaker recorded, as one piece of the meeting's recording on the "tab" channel (everyone
 * in the call), so finalize, transcription, speakers and the deletion of the audio run as for a browser's recording.
 */
export async function storeBotAudio(meetingId: string, startMs: number, body: ReadableStream<Uint8Array>, spoke: NamedTurn[] = [], chat: BotChat[] = []) {
  const [row] = await db.select({ rec: recordings, workspaceId: meetings.workspaceId }).from(recordings).innerJoin(meetings, eq(meetings.id, recordings.meetingId)).where(and(eq(recordings.meetingId, meetingId), sql`${recordings.kind} <> 'upload'`, inArray(recordings.status, ["open", "finalizing"]))).limit(1);
  if (!row) return;
  const { rec, workspaceId } = row;
  const dir = path.join(recordingDir(workspaceId, rec.id), "tab");
  await mkdir(dir, { recursive: true });
  const [{ seq }] = await db.select({ seq: sql<number>`coalesce(max(${recordingChunks.seq}) + 1, 0)::int` }).from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id));
  const raw = path.join(dir, `bot-${seq}`);
  const file = path.join(dir, String(seq).padStart(6, "0"));
  try {
    await pipeline(Readable.fromWeb(body as NodeStream<Uint8Array>), createWriteStream(raw));
    // One format whatever the bot recorded, with a length and a header joinPieces knows.
    // aresample fills the holes a call leaves in it: without them every line after a hole would be timed too early.
    await ffmpeg(["-i", raw, "-vn", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-c:a", "libopus", "-b:a", "48k", "-f", "webm", file]);
  } finally {
    await rm(raw, { force: true });
  }
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  const { durationMs } = await probe(file);
  const named = await onRecording(spoke, rec.startedAt.getTime() + startMs, startMs, file).catch((e) => (console.warn("[meetings] names from the call:", (e as Error).message.slice(0, 200)), []));
  const clientInfo = {
    ...rec.clientInfo,
    ...(named.length ? { spoke: [...((rec.clientInfo.spoke as NamedTurn[] | undefined) ?? []), ...named] } : {}),
    ...(chat.length ? { chat: [...((rec.clientInfo.chat as BotChat[] | undefined) ?? []), ...chat] } : {}),
  };
  await db.update(recordings).set({ channels: ["tab"], clientInfo, updatedAt: new Date() }).where(eq(recordings.id, rec.id));
  await db.insert(recordingChunks).values({ recordingId: rec.id, channel: "tab", seq, startMs, durationMs, mime: "audio/webm", sizeBytes: (await stat(file)).size, sha256: hash.digest("hex"), storageKey: storageKey(file) });
}

/** Turns on the wall clock -> on the recording's clock. The bot's clock and its sound differ by some seconds, more towards the end, so they are matched by ear. */
async function onRecording(spoke: NamedTurn[], wallStart: number, startMs: number, file: string): Promise<NamedTurn[]> {
  if (!spoke.length) return [];
  const pcm = `${file}.level`;
  try {
    await ffmpeg(["-i", file, "-ac", "1", "-ar", "2000", "-f", "s16le", pcm]);
    const b = await readFile(pcm);
    const level: number[] = [];
    for (let o = 0; o + 400 <= b.length; o += 400) {
      let sum = 0;
      for (let i = o; i < o + 400; i += 2) sum += Math.abs(b.readInt16LE(i));
      level.push(Math.log10(1 + sum / 200)); // 100 ms
    }
    const turns = spoke.map((t) => ({ ...t, startMs: t.startMs - wallStart, endMs: t.endMs - wallStart }));
    const { shift, rate } = placeOnto(turns, level);
    const place = (ms: number) => Math.round(ms * rate + shift + startMs);
    return mergeTurns(turns.map((t) => ({ ...t, startMs: place(t.startMs), endMs: place(t.endMs) })));
  } finally {
    await rm(pcm, { force: true });
  }
}

/** The first bytes of a new recorder stream: WebM's EBML header, Ogg's first page, MP4's file type box. */
const HEADER_BYTES = 8;
const startsStream = (b: Buffer) => b.length >= HEADER_BYTES && (b.readUInt32BE(0) === 0x1a45dfa3 || (b.toString("latin1", 0, 4) === "OggS" && (b[5] & 2) !== 0) || b.toString("latin1", 4, 8) === "ftyp");

/** Lines are timed from the joined file, so each stream starts at its own recorded time, with silence before it. */
async function atOwnTimes(sessions: { startMs: number; file: string }[], ext: string, out: string) {
  const laid = sessions.map((s, i) => `[${i}:a]aresample=async=1:first_pts=0,adelay=${Math.max(0, Math.round(s.startMs))}:all=1[a${i}]`);
  const mix = `${sessions.map((_, i) => `[a${i}]`).join("")}amix=inputs=${sessions.length}:duration=longest:normalize=0[out]`;
  const codec = ext === "webm" || ext === "ogg" ? ["-c:a", "libopus"] : [];
  // SAFE_INPUT covers only the first input, so it is repeated before the others.
  await ffmpeg([...sessions.flatMap((s, i) => [...(i ? SAFE_INPUT : []), "-i", s.file]), "-filter_complex", [...laid, mix].join(";"), "-map", "[out]", ...codec, out]);
}

/** One joining pass; false when more pieces arrived meanwhile. */
async function joinPieces(recordingId: string): Promise<boolean> {
  const [row] = await db.select({ rec: recordings, m: meetings }).from(recordings).innerJoin(meetings, eq(meetings.id, recordings.meetingId)).where(eq(recordings.id, recordingId));
  if (!row || row.rec.status === "ready") return true;
  const { rec, m } = row;
  const read: { id: string; storageKey: string }[] = [];
  const files: Partial<Record<RecordingChannel, FinalFile>> = { ...rec.finalFiles };
  // Pieces that arrived after an automatic stop can run past the length noted then.
  const [{ end }] = await db.select({ end: sql<number>`coalesce(max(${recordingChunks.startMs} + ${recordingChunks.durationMs}), 0)::bigint` }).from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id));
  const length = Math.max(rec.durationMs ?? m.recordedMs ?? 0, Number(end));
  if (length > (rec.durationMs ?? m.recordedMs ?? 0)) {
    await db.update(recordings).set({ durationMs: length }).where(eq(recordings.id, rec.id));
    await db.update(meetings).set({ recordedMs: length }).where(eq(meetings.id, m.id));
  }
  for (const channel of rec.channels) {
    const chunks = await db.select().from(recordingChunks).where(and(eq(recordingChunks.recordingId, rec.id), eq(recordingChunks.channel, channel))).orderBy(asc(recordingChunks.seq));
    // Already joined by an earlier try (its pieces are gone): keep that file, don't call the whole channel a hole.
    if (!chunks.length && files[channel]) continue;
    read.push(...chunks);
    const existing = await db.select().from(recordingGaps).where(and(eq(recordingGaps.recordingId, rec.id), eq(recordingGaps.channel, channel)));
    // Holes in the pieces' coverage that no reported gap explains.
    for (const h of coverageHoles(chunks, length)) {
      if (existing.some((g) => g.startMs <= h.startMs + 2000 && g.endMs >= h.endMs - 2000)) continue;
      await db.insert(recordingGaps).values({ recordingId: rec.id, channel, startMs: h.startMs, endMs: h.endMs, reason: "unknown" });
    }
    if (!chunks.length) continue;
    const dir = path.join(recordingDir(m.workspaceId, rec.id), channel);
    const ext = extFor(chunks[0].mime, "webm");
    await mkdir(dir, { recursive: true });
    const joined = path.join(dir, `joined.${ext}`);
    const out = path.join(recordingDir(m.workspaceId, rec.id), `${channel}.${ext}`);
    // A reload or a lost microphone starts a new stream, with its own header: each goes to its own file.
    // A recorder may send a few bytes on their own: too few to tell what they are, so they are read with the next piece.
    const sessions: { startMs: number; file: string }[] = [];
    let held: { bytes: Buffer; startMs: number } | null = null;
    const add = async (bytes: Buffer, startMs: number, fresh: boolean) => {
      if (fresh || !sessions.length) {
        sessions.push({ startMs, file: sessions.length ? `${joined}.${sessions.length}` : joined });
        await writeFile(sessions.at(-1)!.file, new Uint8Array());
      }
      await appendFile(sessions.at(-1)!.file, bytes);
    };
    for (const c of chunks) {
      let bytes: Buffer = await readFile(storagePath(c.storageKey));
      let startMs = c.startMs;
      let fresh = startsStream(bytes);
      if (held && fresh) await add(held.bytes, held.startMs, false); // the short piece was the end of the stream before
      else if (held) {
        bytes = Buffer.concat([held.bytes, bytes]);
        startMs = held.startMs;
        fresh = startsStream(bytes);
      }
      held = null;
      if (bytes.length < HEADER_BYTES) held = { bytes, startMs };
      else await add(bytes, startMs, fresh);
    }
    if (held) await add(held.bytes, held.startMs, false);
    try {
      if (sessions.length === 1 && sessions[0].startMs <= 1000) await ffmpeg(["-i", joined, "-vn", "-c:a", "copy", out]);
      else {
        // A stream that can't be opened at all must not cost the others their place.
        const readable: typeof sessions = [];
        for (const s of sessions) if (await ffmpeg(["-i", s.file, "-t", "0.1", "-f", "null", "-"]).then(() => true, () => false)) readable.push(s);
        await atOwnTimes(readable, ext, out);
      }
      for (const s of sessions) await rm(s.file, { force: true });
    } catch {
      // ponytail: a stream ffmpeg can't read is kept as the raw join; its lines may then sit early.
      await rm(out, { force: true });
      for (const s of sessions.slice(1)) {
        await appendFile(joined, await readFile(s.file));
        await rm(s.file, { force: true });
      }
      await (await import("node:fs/promises")).rename(joined, out);
    }
    const size = (await stat(out)).size;
    const sum = chunks.reduce((n, c) => n + c.durationMs, 0);
    const real = await probe(out).catch(() => null);
    if (real && Math.abs(real.durationMs - sum) > 1000) console.warn(`[meetings] recording ${rec.id} ${channel}: joined length differs from the pieces by ${Math.abs(real.durationMs - sum)} ms`);
    files[channel] = { storage_key: storageKey(out), mime: chunks[0].mime.split(";")[0], size_bytes: size };
    // No live transcript: the whole channel is one gap, so repair_gaps transcribes all of it from the joined file.
    if ((!liveTranscriptOn() || rec.clientInfo.source === "notetaker") && length > 0) await reportCaptureGap(null, rec.id, { channel, startMs: 0, endMs: length, reason: "unknown" });
    // Noted before the pieces go, so a failure in the next channel can't lose this one.
    await db.update(recordings).set({ finalFiles: files }).where(eq(recordings.id, rec.id));
  }
  const total = Object.values(files).reduce((n, f) => n + (f?.size_bytes ?? 0), 0);
  // The upload takes the same row lock, so no piece can slip in between this look and "ready".
  const done = await db.transaction(async (tx) => {
    await tx.select({ id: recordings.id }).from(recordings).where(eq(recordings.id, rec.id)).for("update");
    const now = await tx.select({ id: recordingChunks.id }).from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id));
    const seen = new Set(read.map((c) => c.id));
    if (now.some((c) => !seen.has(c.id))) return false;
    await tx.update(recordings).set({ status: "ready", finalFiles: files, totalBytes: total, updatedAt: new Date() }).where(eq(recordings.id, rec.id));
    if (read.length) await tx.delete(recordingChunks).where(inArray(recordingChunks.id, read.map((c) => c.id)));
    await enqueue(tx, "repair_gaps", { recordingId: rec.id }, { dedupe: `repair:${rec.id}` });
    return true;
  });
  if (done) for (const c of read) await rm(storagePath(c.storageKey), { force: true });
  return done;
}

/**
 * PBS keeps no audio: once a recording is transcribed, its speakers separated and matched, every file of it (both
 * channels, an upload, the safety copy) is deleted and the recording is marked removed. Only the transcript stays.
 * A failure is logged (and noted on the recording by removeAudioFiles); the files are then removed by the next attempt.
 */
async function dropAudio(recordingId: string) {
  await (await import("./admin")).removeAudioFiles(recordingId).catch(async (e) => {
    console.warn("[meetings] audio removal failed:", (e as Error).message.slice(0, 200));
    await enqueue(db, "remove_audio", { recordingId }, { dedupe: `remove_audio:${recordingId}`, runAt: new Date(Date.now() + 60_000) });
  });
}

/** How many people were invited: a ceiling hint for speaker separation. None invited but the owner: no hint. */
async function invited(meetingId: string): Promise<number | undefined> {
  const n = (await db.select({ id: meetingAttendees.id }).from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId))).length;
  return n > 1 ? n : undefined;
}

/* meetings.transcribe_ahead (while the meeting runs) ------------------------------------------------------------ */

/** In the recording's folder, so both go with the audio. */
const aheadFile = (workspaceId: string, recordingId: string, channel: RecordingChannel) => path.join(recordingDir(workspaceId, recordingId), `ahead-${channel}.json`);
const turnsFile = (workspaceId: string, recordingId: string, channel: RecordingChannel) => path.join(recordingDir(workspaceId, recordingId), `turns-${channel}.json`);

/** Queues the work for every meeting that is being recorded now. The worker calls it every half minute. */
export async function queueAhead(workspaceId?: string) {
  if (!aheadOn() || liveTranscriptOn()) return;
  const open = await db
    .select({ id: recordings.id })
    .from(recordings)
    .innerJoin(meetings, eq(meetings.id, recordings.meetingId))
    .innerJoin(transcripts, eq(transcripts.meetingId, meetings.id))
    .where(and(eq(recordings.status, "open"), sql`${recordings.kind} <> 'upload'`, inArray(meetings.status, ["recording", "paused"]), eq(transcripts.provider, "whisper"), lt(recordings.startedAt, new Date(Date.now() - AHEAD_MS())), workspaceId ? eq(meetings.workspaceId, workspaceId) : undefined));
  for (const r of open) await enqueue(db, "transcribe_ahead", { recordingId: r.id }, { dedupe: `ahead:${r.id}` });
}

/**
 * Transcribes one more piece of a meeting that still runs, so that little is left after Stop (server/stt/ahead.ts). One
 * piece per run: the worker takes a finished meeting's recording first. What fails here is simply done after Stop.
 */
export async function transcribeAheadOf(recordingId: string) {
  const [row] = await db.select({ rec: recordings, m: meetings }).from(recordings).innerJoin(meetings, eq(meetings.id, recordings.meetingId)).where(eq(recordings.id, recordingId));
  if (!row || row.rec.status !== "open" || !aheadOn()) return;
  const { rec, m } = row;
  const bot = readNt(m.options)?.audio?.find((a) => !a.stored);
  for (const channel of bot ? (["tab"] as const) : rec.channels) {
    const file = aheadFile(m.workspaceId, rec.id, channel);
    const doneMs = await aheadUntil(file, m.language);
    // The clock first: the sound itself is only fetched when a piece can be there.
    if (!pieceReady(doneMs, Date.now() - rec.startedAt.getTime())) continue;
    const pcm = bot ? await botSoFar(m.workspaceId, rec.id, bot) : await channelSoFar(m.workspaceId, rec.id, channel, doneMs);
    if (pcm && (await transcribeAhead(pcm, m.language, await meetingVocabulary(m.id), file))) throw new RetryLater(0, false); // maybe one more
  }
}

/** The sound of a call the notetaker is in, as storeBotAudio will store it. A second visit (Retry) starts later and is left for after Stop. */
async function botSoFar(workspaceId: string, recordingId: string, bot: { id: number; offsetMs: number }): Promise<Buffer | null> {
  if (bot.offsetMs > 1000) return null;
  const { botAdapter } = await import("./notetaker-bot");
  const body = await botAdapter().audio?.(bot.id, true);
  if (!body) return null;
  const raw = path.join(recordingDir(workspaceId, recordingId), "so-far-bot");
  await mkdir(path.dirname(raw), { recursive: true });
  try {
    await pipeline(Readable.fromWeb(body as NodeStream<Uint8Array>), createWriteStream(raw));
    return await pcmOf(raw, ["-af", "aresample=async=1:first_pts=0"]);
  } finally {
    await rm(raw, { force: true });
  }
}

/** A browser's pieces without a hole from the start on, up to where a second stream starts (a reload): that is laid out after Stop. */
async function channelSoFar(workspaceId: string, recordingId: string, channel: RecordingChannel, doneMs: number): Promise<Buffer | null> {
  const chunks = await db.select().from(recordingChunks).where(and(eq(recordingChunks.recordingId, recordingId), eq(recordingChunks.channel, channel))).orderBy(asc(recordingChunks.seq));
  const hole = chunks.findIndex((c, i) => c.seq !== i);
  const whole = hole < 0 ? chunks : chunks.slice(0, hole);
  const last = whole.at(-1);
  if (!last || whole[0].startMs > 1000 || !pieceReady(doneMs, last.startMs + last.durationMs)) return null;
  const raw = path.join(recordingDir(workspaceId, recordingId), `so-far-${channel}`);
  try {
    await writeFile(raw, new Uint8Array());
    for (const [i, c] of whole.entries()) {
      const bytes = await readFile(storagePath(c.storageKey));
      if (i && startsStream(bytes)) break;
      await appendFile(raw, bytes);
    }
    return await pcmOf(raw);
  } finally {
    await rm(raw, { force: true });
  }
}

// ponytail: the whole sound so far is decoded for each piece (a second or two an hour in); decode only its end if that shows.
async function pcmOf(raw: string, filter: string[] = []): Promise<Buffer> {
  const pcm = `${raw}.pcm`;
  try {
    await ffmpeg(["-i", raw, "-vn", ...filter, "-ac", "1", "-ar", "16000", "-f", "s16le", pcm]);
    return await readFile(pcm);
  } finally {
    await rm(pcm, { force: true });
  }
}

/* meetings.repair_gaps ---------------------------------------------------------------------------------------- */

/** Longest one gap's transcription may take: one channel of a 2-hour meeting at the measured 0.3 x real time is 36 min; 3 times that, rounded up = 2 h. */
const REPAIR_MAX_MS = 2 * 3600_000;

/** Transcribes each open gap from the safety copy (source repair); a gap with no audio becomes unrecoverable. */
export async function repairGaps(recordingId: string, attempt: number) {
  const [row] = await db.select({ rec: recordings, m: meetings, t: transcripts }).from(recordings).innerJoin(meetings, eq(meetings.id, recordings.meetingId)).leftJoin(transcripts, eq(transcripts.meetingId, meetings.id)).where(eq(recordings.id, recordingId));
  if (!row) return;
  const { rec, m, t } = row;
  const gaps = await db.select().from(recordingGaps).where(and(eq(recordingGaps.recordingId, rec.id), inArray(recordingGaps.status, ["open", "repairing"])));
  const vocabulary = await meetingVocabulary(m.id);
  let added = 0;
  let failure: string | null = null;
  for (const g of gaps) {
    const f = rec.finalFiles[g.channel];
    const covered = f && (rec.durationMs ?? 0) > g.startMs;
    if (!f || !covered || !t) {
      await db.update(recordingGaps).set({ status: "unrecoverable", updatedAt: new Date() }).where(eq(recordingGaps.id, g.id));
      continue;
    }
    await db.update(recordingGaps).set({ status: "repairing" }).where(eq(recordingGaps.id, g.id));
    const cut = path.join(recordingDir(m.workspaceId, rec.id), `gap-${g.id}.flac`);
    try {
      await ffmpeg(["-ss", String(g.startMs / 1000), "-to", String(g.endMs / 1000), "-i", storagePath(f.storage_key), "-ac", "1", "-ar", "16000", cut]);
      // Voices are separated here too: only now are there word times to cut a line where the speaker changes.
      // relabelSpeakers below then numbers them over the whole file.
      const segs = await transcribeFileWith(m.workspaceId, t.provider as ProviderId, cut, m.language, REPAIR_MAX_MS, true, vocabulary, await invited(m.id), m.id, g.startMs === 0 ? { ahead: aheadFile(m.workspaceId, rec.id, g.channel), turns: turnsFile(m.workspaceId, rec.id, g.channel) } : {});
      // Together: a process that stops in between must not leave lines on an open gap, to be written a second time.
      added += await db.transaction(async (tx) => {
        const saved = await appendSegmentsIn(tx, m.id, rec.id, g.channel, segs, "repair", { mode: m.mode, offsetMs: g.startMs });
        await tx.update(recordingGaps).set({ status: "repaired", repairedAt: new Date(), updatedAt: new Date() }).where(eq(recordingGaps.id, g.id));
        return saved.length;
      });
    } catch (e) {
      await db.update(recordingGaps).set({ status: "open" }).where(eq(recordingGaps.id, g.id));
      if (e instanceof SttError && e.retryable && attempt < 2) throw new RetryLater(60_000);
      console.warn(`[meetings] recording ${rec.id} could not be transcribed: ${(e as Error).message.slice(0, 500)}`);
      failure = why(e); // the gap stays open and the audio is kept for "Try again"
    } finally {
      await rm(cut, { force: true });
    }
  }
  await relabelSpeakers(m.id).catch((e) => console.warn("[meetings] speaker separation failed:", (e as Error).message.slice(0, 200)));
  await nameFromCall(m.id).catch((e) => console.warn("[meetings] names from the call failed:", (e as Error).message.slice(0, 200)));
  await suggestSpeakers(m.id).catch((e) => console.warn("[meetings] voice matching failed:", (e as Error).message.slice(0, 200)));
  await addChat(m.id).catch((e) => console.warn("[meetings] the call's chat:", (e as Error).message.slice(0, 200)));
  if (failure !== null) return giveUp(rec.id, `${failure} The audio is kept, so you can try again.`);
  // Nothing heard at all: that may be the engine's fault, so the audio stays and the gaps stay open for "Try again".
  // Someone who knows the meeting was silent removes the audio or the meeting as usual.
  const heard = gaps.filter((g) => rec.finalFiles[g.channel] && (rec.durationMs ?? 0) > g.startMs);
  if (t && heard.length) {
    const [line] = await db.select({ id: schema.transcriptSegments.id }).from(schema.transcriptSegments).where(eq(schema.transcriptSegments.transcriptId, t.id)).limit(1);
    if (!line) {
      await db.update(recordingGaps).set({ status: "open", repairedAt: null }).where(inArray(recordingGaps.id, heard.map((g) => g.id)));
      return giveUp(rec.id, "No speech was found in this recording. The audio is kept, so you can try again.");
    }
  }
  await finalizeTranscript(m.id);
  await dropAudio(rec.id);
  await db.update(meetings).set({ failureReason: null }).where(eq(meetings.id, m.id));
  // Repairs that land after the summary was written: offer "Regenerate summary" (spec Stop logic 4).
  if (added && m.summaryStatus === "ready") await db.update(meetings).set({ transcriptEditedSinceSummary: true }).where(eq(meetings.id, m.id));
}

/**
 * Local Whisper has no speakers while live, so at Stop the one channel that carries several voices (the meeting tab
 * online, the room mic in person) is separated over its whole file and its lines become speaker_1, speaker_2...
 * The "us" mic line stays the recorder. Echo is suppressed first, because it needs the "us"/"them" labels.
 */
export async function relabelSpeakers(meetingId: string) {
  await relabelSharedChannel(meetingId);
  await relabelMic(meetingId);
}

/** MT-23: the notetaker's call: each line gets the person the call showed speaking. Lines it showed nobody for keep their voice's number. */
export async function nameFromCall(meetingId: string) {
  const [row] = await db.select({ m: meetings, rec: recordings, t: transcripts }).from(meetings).innerJoin(recordings, eq(recordings.meetingId, meetings.id)).innerJoin(transcripts, eq(transcripts.meetingId, meetings.id)).where(eq(meetings.id, meetingId)).limit(1);
  const spoke = row?.rec.clientInfo.spoke as NamedTurn[] | undefined;
  if (!row || !spoke?.length) return;
  const seg = schema.transcriptSegments;
  const all = await db.select().from(seg).where(and(eq(seg.transcriptId, row.t.id), eq(seg.channel, "tab"))).orderBy(asc(seg.startMs));
  const segs = all.filter((s) => !s.editedBy); // a person's own correction stays
  const names = nameLines(segs.map((s) => ({ startMs: s.startMs, endMs: s.endMs, voice: s.speakerLabel })), spoke);
  const { labelSpeaker } = await import("./notetaker");
  let n = Math.max(0, ...all.map((s) => Number(/^speaker_(\d+)$/.exec(s.speakerLabel)?.[1] ?? 0)));
  for (const name of new Set(names)) {
    if (!name) continue;
    const label = await labelSpeaker(row.m, name, `speaker_${++n}`);
    await db.update(seg).set({ speakerLabel: label }).where(inArray(seg.id, segs.filter((_, i) => names[i] === name).map((s) => s.id)));
  }
}

/** MT-23: what was written in the call's chat joins the transcript at its time, under its writer's name, so notes and tasks use it. */
export async function addChat(meetingId: string) {
  const [row] = await db.select({ m: meetings, rec: recordings }).from(meetings).innerJoin(recordings, eq(recordings.meetingId, meetings.id)).where(and(eq(meetings.id, meetingId), sql`${recordings.clientInfo} ? 'chat'`)).limit(1);
  if (!row) return;
  const { labelSpeaker } = await import("./notetaker");
  const { appendSegmentsIn } = await import("./service");
  const seg = schema.transcriptSegments;
  const taken = await db.select({ startMs: seg.startMs, label: seg.speakerLabel }).from(seg).where(eq(seg.recordingId, row.rec.id));
  const starts = new Set(taken.map((s) => s.startMs));
  let n = Math.max(0, ...taken.map((s) => Number(/^speaker_(\d+)$/.exec(s.label)?.[1] ?? 0)));
  const labels = new Map<string, string>();
  const lines: { startMs: number; endMs: number; text: string; speaker?: string }[] = [];
  for (const c of row.rec.clientInfo.chat as BotChat[]) {
    if (c.name && !labels.has(c.name)) labels.set(c.name, await labelSpeaker(row.m, c.name, `speaker_${++n}`));
    let startMs = Math.min(Math.max(0, c.at - row.rec.startedAt.getTime()), row.rec.durationMs ?? Infinity);
    while (starts.has(startMs)) startMs++; // one start holds one line
    starts.add(startMs);
    lines.push({ startMs, endMs: startMs + 1, text: `${CHAT_MARK}${c.text}`, speaker: labels.get(c.name) });
  }
  await db.transaction(async (tx) => {
    await appendSegmentsIn(tx, meetingId, row.rec.id, "tab", lines, "repair", { mode: row.m.mode });
    await tx.update(recordings).set({ clientInfo: sql`${recordings.clientInfo} - 'chat'` }).where(eq(recordings.id, row.rec.id)); // once only
  });
}

async function relabelSharedChannel(meetingId: string) {
  const { diarizationAvailable, speakerTurns, assignSpeakers } = await import("../../../server/stt/diarize");
  const [row] = await db.select({ m: meetings, t: transcripts }).from(meetings).innerJoin(transcripts, eq(transcripts.meetingId, meetings.id)).where(eq(meetings.id, meetingId));
  if (!row || row.t.provider !== "whisper" || !diarizationAvailable()) return;
  const channel = row.m.mode === "online" ? "tab" : row.m.mode === "in_person" ? "mic" : null;
  const [rec] = channel ? await db.select().from(recordings).where(eq(recordings.meetingId, meetingId)).limit(1) : [];
  const file = channel && rec?.finalFiles[channel];
  if (!channel || !file) return;
  const { suppressEchoSegments } = await import("./service");
  await suppressEchoSegments(db, row.t.id);
  const segs = await db.select().from(schema.transcriptSegments).where(and(eq(schema.transcriptSegments.transcriptId, row.t.id), eq(schema.transcriptSegments.channel, channel)));
  if (!segs.length) return;
  // Already numbered by one pass over the whole channel while it was transcribed: hearing it again would only double
  // the wait (separation takes about as long as the recording on a slow server).
  const gaps = await db.select({ startMs: recordingGaps.startMs }).from(recordingGaps).where(and(eq(recordingGaps.recordingId, rec.id), eq(recordingGaps.channel, channel)));
  if (!liveTranscriptOn() && gaps.length === 1 && gaps[0].startMs === 0 && segs.every((x) => /^speaker_\d+$/.test(x.speakerLabel))) return;
  const wav = path.join(recordingDir(row.m.workspaceId, rec.id), `diarize-${channel}.wav`);
  try {
    await ffmpeg(["-i", storagePath(file.storage_key), "-vn", "-ac", "1", "-ar", "16000", wav]);
    const turns = await speakerTurns(wav, rec.durationMs ?? row.m.recordedMs, { expected: await invited(meetingId) });
    const out = assignSpeakers(segs.map((x) => ({ startMs: x.startMs, endMs: x.endMs, text: x.text })), turns);
    // Keep each person's live number (and any name already matched to it) through the clean-up.
    const keep = alignLabels(out.map((o) => o.speaker!), segs.map((x) => x.speakerLabel));
    for (const [i, x] of segs.entries()) {
      const label = keep.get(out[i].speaker!)!;
      if (label !== x.speakerLabel) await db.update(schema.transcriptSegments).set({ speakerLabel: label }).where(eq(schema.transcriptSegments.id, x.id));
    }
  } finally {
    await rm(wav, { force: true });
  }
}

/**
 * A live recording's mic is labelled "us" line by line, but one mic often carries several people. At Stop the whole mic
 * file is separated; the owner's voice (matched to their voice profile) stays "us", every other voice becomes mic_1,
 * mic_2... by first appearance ("Speaker 1", "Speaker 2"), and suggestSpeakers then names the ones with a profile.
 * One voice only: nothing changes. Safe to run again (it starts from "us" and mic_N lines).
 */
export async function relabelMic(meetingId: string) {
  const { diarizationAvailable, diarize, speakerTurns, assignSpeakers } = await import("../../../server/stt/diarize");
  if (!diarizationAvailable()) return;
  const [row] = await db.select({ m: meetings, t: transcripts }).from(meetings).innerJoin(transcripts, eq(transcripts.meetingId, meetings.id)).where(eq(meetings.id, meetingId));
  if (!row || row.m.mode !== "online") return;
  const [rec] = await db.select().from(recordings).where(and(eq(recordings.meetingId, meetingId), sql`${recordings.kind} <> 'upload'`)).limit(1);
  const file = rec?.finalFiles.mic;
  if (!file) return;
  const { suppressEchoSegments } = await import("./service");
  await suppressEchoSegments(db, row.t.id);
  const all = await db.select().from(schema.transcriptSegments).where(and(eq(schema.transcriptSegments.transcriptId, row.t.id), eq(schema.transcriptSegments.channel, "mic"), eq(schema.transcriptSegments.isSuppressed, false)));
  const segs = all.filter((x) => x.speakerLabel === "us" || /^mic_\d+$/.test(x.speakerLabel));
  if (!segs.length) return;
  const wav = path.join(recordingDir(row.m.workspaceId, rec.id), "diarize-mic.wav");
  try {
    await ffmpeg(["-i", storagePath(file.storage_key), "-vn", "-ac", "1", "-ar", "16000", wav]);
    // The voices heard while this channel was transcribed, unless the mic has a threshold of its own.
    const heard = process.env.SHERPA_MIC_CLUSTER_THRESHOLD ? null : await readFile(turnsFile(row.m.workspaceId, rec.id, "mic"), "utf8").then((s) => JSON.parse(s) as Awaited<ReturnType<typeof speakerTurns>>, () => null);
    // One mic in a room is noisy: a high threshold keeps one person one voice, and tiny voices fold into the big ones.
    const turns = heard ?? await speakerTurns(wav, rec.durationMs ?? row.m.recordedMs, { expected: await invited(meetingId) }, (w, d, n, _t, signal) => diarize(w, d, n, process.env.SHERPA_MIC_CLUSTER_THRESHOLD, signal));
    const out = assignSpeakers(segs.map((x) => ({ startMs: x.startMs, endMs: x.endMs, text: x.text })), turns);
    const cluster = segs.map((_, i) => out[i].speaker!);
    let label = new Map<string, string>(); // cluster -> final label
    if (new Set(cluster).size < 2) label = new Map(cluster.map((c) => [c, "us"]));
    else {
      // The owner's own voice stays "us" when their voice profile matches one of the clusters.
      let ownerCluster: string | null = null;
      const owner = (await attendeeProfiles(meetingId, row.m.ownerUserId))[0];
      if (owner && embeddingAvailable()) {
        const pcm = wavPcm(await readFile(wav));
        const vecs = await clusterVectors(pcm, segs.map((x, i) => ({ label: cluster[i], start_ms: x.startMs, end_ms: x.endMs })));
        ownerCluster = assignProfiles(vecs, [owner])[0]?.label ?? null;
      }
      let n = 0;
      for (const c of new Set(cluster)) label.set(c, c === ownerCluster ? "us" : `mic_${++n}`);
    }
    for (const [i, x] of segs.entries()) {
      const to = label.get(cluster[i])!;
      if (to !== x.speakerLabel) await db.update(schema.transcriptSegments).set({ speakerLabel: to }).where(eq(schema.transcriptSegments.id, x.id));
    }
  } finally {
    await rm(wav, { force: true });
  }
}

/* meetings.transcribe_upload (MT-8, MT-22) ------------------------------------------------------------------- */

/** What the meeting page says about a failed transcription. The engine's own words can hold server paths: they are logged only. */
const why = (e: unknown) => {
  const code = (e as { code?: unknown }).code;
  if (code === "not_enough_memory") return "This server doesn't have enough memory to transcribe.";
  return code === "timeout" ? "The speech service took too long." : "The recording couldn't be transcribed.";
};

const SIX_HOURS = 6 * 3600_000;
const UPLOAD_DELAYS = [60_000, 300_000, 900_000];

async function failMeeting(meetingId: string, recordingId: string | null, reason: string) {
  await db.update(meetings).set({ status: "failed", failureReason: reason, summaryStatus: "none", updatedAt: new Date() }).where(eq(meetings.id, meetingId));
  if (recordingId) await db.update(recordings).set({ status: "failed", updatedAt: new Date() }).where(eq(recordings.id, recordingId));
  await db.update(transcripts).set({ status: "failed", error: reason }).where(eq(transcripts.meetingId, meetingId));
  // Notes still waiting for this transcript would block the ones a retry asks for.
  await db.update(meetingSummaries).set({ status: "failed", error: reason }).where(and(eq(meetingSummaries.meetingId, meetingId), eq(meetingSummaries.status, "queued")));
}

/**
 * A recording that couldn't be finished or transcribed, after the last try. The audio and pieces stay for "Try again"
 * (completeRecordingUpload). A meeting that already has lines stays readable; one with none is shown as failed.
 */
export async function giveUp(recordingId: string, reason: string) {
  const [row] = await db.select({ meetingId: recordings.meetingId }).from(recordings).where(eq(recordings.id, recordingId));
  if (!row) return;
  const [line] = await db.select({ id: schema.transcriptSegments.id }).from(schema.transcriptSegments).innerJoin(transcripts, eq(transcripts.id, schema.transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, row.meetingId)).limit(1);
  if (!line) return failMeeting(row.meetingId, recordingId, reason);
  await finalizeTranscript(row.meetingId);
  await db.update(recordings).set({ status: "failed", updatedAt: new Date() }).where(eq(recordings.id, recordingId));
  await db.update(meetings).set({ failureReason: reason, updatedAt: new Date() }).where(eq(meetings.id, row.meetingId));
}

export async function transcribeUploadedRecording(recordingId: string, attempt: number) {
  const [row] = await db.select({ rec: recordings, m: meetings, t: transcripts }).from(recordings).innerJoin(meetings, eq(meetings.id, recordings.meetingId)).innerJoin(transcripts, eq(transcripts.meetingId, meetings.id)).where(eq(recordings.id, recordingId));
  if (!row || row.rec.kind !== "upload") return;
  const { rec, m, t } = row;
  // The transcript is final already: a run that stopped on the way out only has the rest to do.
  if (t.status === "ready" && rec.status === "ready") {
    await dropAudio(rec.id);
    return queueAfterTranscript(m.id, "upload", m.ownerUserId);
  }
  const dir = recordingDir(m.workspaceId, rec.id);
  let kept = rec.finalFiles.upload ? storagePath(rec.finalFiles.upload.storage_key) : null;
  // 1. Join the pieces into the original file (once); a video keeps only its audio track.
  if (!kept) {
    const chunks = await db.select().from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id)).orderBy(asc(recordingChunks.seq));
    if (!chunks.length || chunks.some((c, i) => c.seq !== i)) return failMeeting(m.id, rec.id, "Some pieces of the file are missing. Upload it again.");
    const ext = (rec.sourceName?.split(".").pop() ?? "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "bin";
    const original = path.join(dir, `original.${ext}`);
    await writeFile(original, new Uint8Array());
    for (const c of chunks) await appendFile(original, await readFile(storagePath(c.storageKey)));
    const info = await probe(original).catch(() => null);
    if (!info || info.durationMs <= 0) {
      await rm(original, { force: true });
      return failMeeting(m.id, rec.id, "This file isn't audio or video PBS can read.");
    }
    kept = original;
    if (info.hasVideo) {
      kept = path.join(dir, "audio.m4a");
      await ffmpeg(["-i", original, "-vn", "-ac", "1", "-c:a", "aac", "-b:a", "96k", kept]);
      await rm(original, { force: true });
    }
    const size = (await stat(kept)).size;
    const { settings, timeZone } = await workspaceMeta(m.workspaceId);
    const { deleteAfterDate } = await import("../../lib/meetings/access");
    await db
      .update(recordings)
      .set({ finalFiles: { upload: { storage_key: storageKey(kept), mime: info.hasVideo ? "audio/mp4" : (chunks[0].mime || "application/octet-stream"), size_bytes: size } }, totalBytes: size, durationMs: info.durationMs, endedAt: new Date(), deleteAfter: deleteAfterDate(new Date(), settings.audioRetentionDays, timeZone), updatedAt: new Date() })
      .where(eq(recordings.id, rec.id));
    await db.update(meetings).set({ recordedMs: info.durationMs, endedAt: new Date(), startedAt: m.startedAt ?? new Date() }).where(eq(meetings.id, m.id));
    await db.delete(recordingChunks).where(eq(recordingChunks.recordingId, rec.id));
    await rm(path.join(dir, "upload"), { recursive: true, force: true });
    if (info.durationMs > SIX_HOURS) return failMeeting(m.id, rec.id, "Recordings longer than 6 hours can't be processed. Split the file and upload the parts.");
  }
  // 2. Mono 16 kHz FLAC for the speech service, then its batch API.
  const flac = path.join(dir, "speech.flac");
  try {
    await ffmpeg(["-i", kept, "-vn", "-ac", "1", "-ar", "16000", flac]);
    // 7.9: a phone connector's two-channel recording: each side on its own, "Us" and "Them" from the channels (phone-sides.ts).
    const sides = await transcribeSides(m.options, kept, dir, async (file) => transcribeFileWith(m.workspaceId, t.provider as ProviderId, file, m.language, undefined, false, await meetingVocabulary(m.id), undefined, m.id));
    const segs = sides ?? await transcribeFileWith(m.workspaceId, t.provider as ProviderId, flac, m.language, undefined, undefined, await meetingVocabulary(m.id), undefined, m.id);
    if (!segs.some((s) => s.text.trim())) return failMeeting(m.id, rec.id, "No speech was found in this file.");
    await db.delete(schema.transcriptSegments).where(eq(schema.transcriptSegments.transcriptId, t.id)); // a retry starts clean
    await db.update(transcripts).set({ segmentCount: 0, wordCount: 0 }).where(eq(transcripts.id, t.id));
    await appendTranscriptSegments(m.id, rec.id, "upload", segs, "upload", { mode: m.mode });
  } catch (e) {
    const err = e instanceof SttError ? e : new SttError("unknown", (e as Error).message, false);
    if (err.retryable && attempt < 3) throw new RetryLater(UPLOAD_DELAYS[attempt] ?? 900_000);
    console.warn(`[meetings] recording ${rec.id} could not be transcribed: ${err.message.slice(0, 500)}`);
    return failMeeting(m.id, rec.id, `${why(err)} The audio is kept, so you can try again.`);
  } finally {
    await rm(flac, { force: true });
  }
  await db.update(recordings).set({ status: "ready" }).where(eq(recordings.id, rec.id));
  await suggestSpeakers(m.id).catch((e) => console.warn("[meetings] voice matching failed:", (e as Error).message.slice(0, 200)));
  await finalizeTranscript(m.id);
  await dropAudio(rec.id);
  await queueAfterTranscript(m.id, "upload", m.ownerUserId);
}

/* meetings.stale_check (every minute) ----------------------------------------------------------------------- */

/** Stops meetings with no heartbeat for 10 minutes, paused over 30 minutes, or past the longest recording. */
/** A meeting left "processing" with nothing queued for its audio (its job gave up, or was lost) is failed, with Try again. */
async function failStuck(now: Date, workspaceId?: string) {
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from recordings r join meetings m on m.id = r.meeting_id
    where m.status = 'processing' and r.status in ('finalizing', 'ready') and m.updated_at < ${new Date(now.getTime() - 3600_000).toISOString()}::timestamptz
      ${workspaceId ? sql`and m.workspace_id = ${workspaceId}` : sql``}
      and not exists (select 1 from meeting_jobs j where j.status in ('queued', 'running') and j.payload->>'recordingId' = r.id::text)`);
  for (const r of [...rows]) await giveUp(r.id, "The recording couldn't be processed. The audio is kept, so you can try again.");
  // With no recording row there is no audio and nothing to try again.
  const lost = await db.execute<{ id: string }>(sql`
    select m.id from meetings m
    where m.status = 'processing' and m.updated_at < ${new Date(now.getTime() - 3600_000).toISOString()}::timestamptz
      ${workspaceId ? sql`and m.workspace_id = ${workspaceId}` : sql``}
      and not exists (select 1 from recordings r where r.meeting_id = m.id)
      and not exists (select 1 from meeting_jobs j where j.status in ('queued', 'running') and j.payload->>'meetingId' = m.id::text)`);
  for (const m of [...lost]) {
    const [line] = await db.select({ id: schema.transcriptSegments.id }).from(schema.transcriptSegments).innerJoin(transcripts, eq(transcripts.id, schema.transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, m.id)).limit(1);
    if (line) await finalizeTranscript(m.id);
    else await failMeeting(m.id, null, "This meeting has no recording, so there is no transcript.");
  }
}

export async function staleMeetingCheck(now = new Date(), workspaceId?: string) {
  const live = await db.select({ m: meetings }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(and(inArray(meetings.status, ["recording", "paused"]), isNull(pages.deletedAt), workspaceId ? eq(meetings.workspaceId, workspaceId) : undefined));
  await failStuck(now, workspaceId);
  let stopped = 0;
  for (const { m } of live) {
    const { settings } = await workspaceMeta(m.workspaceId);
    const [rec] = await db.select({ pauses: recordings.pauses, startedAt: recordings.startedAt }).from(recordings).where(eq(recordings.meetingId, m.id)).limit(1);
    const open = rec?.pauses.find((p) => !p.wall_end);
    const silent = !m.lastHeartbeatAt || now.getTime() - m.lastHeartbeatAt.getTime() > 10 * 60_000;
    const longPause = m.status === "paused" && open && now.getTime() - Date.parse(open.wall_start) > 30 * 60_000;
    const { recordedMs } = await import("../../lib/meetings/transcript");
    const ms = rec ? recordedMs(rec.startedAt, now, rec.pauses) : 0;
    const tooLong = rec && ms > settings.maxMeetingMinutes * 60_000;
    // 10 minutes before the longest recording time the owner is told once (the notification's source id makes it idempotent).
    if (!silent && !longPause && !tooLong && ms >= (settings.maxMeetingMinutes - 10) * 60_000)
      await notify(db, { workspaceId: m.workspaceId, userIds: [m.ownerUserId], actorId: null, meetingId: m.id, sourceId: `meeting-maxwarn:${m.id}`, subject: (t) => t("stopsSoon"), message: (t) => t("stopsAt", { minutes: String(settings.maxMeetingMinutes) }) });
    if (!silent && !longPause && !tooLong) continue;
    await stopMeeting(null, m.id, tooLong ? "limit_reached" : "auto_stale", { pending: silent && !tooLong });
    stopped++;
    if (longPause || tooLong)
      await notify(db, { workspaceId: m.workspaceId, userIds: [m.ownerUserId], actorId: null, meetingId: m.id, sourceId: `meeting-autostop:${m.id}`, subject: (t) => (longPause ? t("pausedStopped") : t("limitStopped")) });
  }
  // Uploads abandoned for 7 days: the pieces go (spec Uploading edge cases).
  const old = await db.select({ id: recordings.id, meetingId: recordings.meetingId }).from(recordings).where(and(eq(recordings.kind, "upload"), eq(recordings.status, "open"), lt(recordings.createdAt, new Date(now.getTime() - 7 * 86_400_000))));
  for (const r of old) await db.update(pages).set({ deletedAt: now, trashRootId: r.meetingId }).where(and(eq(pages.id, r.meetingId), isNull(pages.deletedAt)));
  return stopped;
}

/* Voice profiles (MT-21) --------------------------------------------------------------------------------------- */

const MODEL_VERSION = "3dspeaker-eres2net-base";

/**
 * Turns the enrolment sample into a voice profile with the local sherpa 3D-Speaker model and stores the embedding
 * encrypted; the sample is deleted once it is made (or when it is unusable).
 */
export async function embedVoiceProfile(profileId: string) {
  const [p] = await db.select().from(voiceProfiles).where(eq(voiceProfiles.id, profileId));
  if (!p?.sampleKey || !embeddingAvailable()) return;
  const wav = `${storagePath(p.sampleKey)}.16k.wav`;
  try {
    await ffmpeg(["-i", storagePath(p.sampleKey), "-vn", "-ac", "1", "-ar", "16000", wav]);
    const embs = await embedFile(wav);
    if (!embs.length) {
      await db.update(voiceProfiles).set({ status: "failed", error: "There wasn't enough clear speech in this recording. Record it again, somewhere quiet." }).where(eq(voiceProfiles.id, p.id));
    } else {
      await db.update(voiceProfiles).set({ status: "ready", embedding: seal(JSON.stringify(meanEmbedding(embs))), modelVersion: MODEL_VERSION, sampleKey: null, error: null, updatedAt: new Date() }).where(eq(voiceProfiles.id, p.id));
    }
    await rm(storagePath(p.sampleKey), { force: true });
  } catch (e) {
    if (e instanceof SttError && e.retryable) throw new RetryLater(60_000);
    await db.update(voiceProfiles).set({ status: "failed", error: "This recording couldn't be read. Record it again." }).where(eq(voiceProfiles.id, p.id));
  } finally {
    await rm(wav, { force: true });
  }
}

/** Invited people with a ready voice profile: [{ id: attendee id, vec }]. */
export async function attendeeProfiles(meetingId: string, onlyUserId?: string): Promise<Profile[]> {
  const { readEmbedding } = await import("./admin");
  const rows = await db.select({ a: meetingAttendees, p: voiceProfiles }).from(meetingAttendees).innerJoin(voiceProfiles, eq(voiceProfiles.userId, meetingAttendees.userId)).where(and(eq(meetingAttendees.meetingId, meetingId), eq(voiceProfiles.status, "ready"), onlyUserId ? eq(meetingAttendees.userId, onlyUserId) : undefined));
  return rows.filter((r) => r.p.embedding && r.p.modelVersion === MODEL_VERSION).map((r) => ({ id: r.a.id, vec: readEmbedding(r.p.embedding!) }));
}

/** Names a separated speaker after an invited person, unless that label or that person already has one. True if set. */
export async function nameSpeaker(meetingId: string, attendeeId: string, label: string): Promise<boolean> {
  const taken = await db.select({ id: meetingAttendees.id }).from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, meetingId), eq(meetingAttendees.speakerLabel, label)));
  if (taken.length) return false;
  const set = await db.update(meetingAttendees).set({ speakerLabel: label }).where(and(eq(meetingAttendees.id, attendeeId), eq(meetingAttendees.meetingId, meetingId), isNull(meetingAttendees.speakerLabel))).returning({ id: meetingAttendees.id });
  return set.length > 0;
}

/**
 * After a meeting: embeds each separated speaker's voice from the recording and suggests the name of the invited
 * person whose voice profile matches (unassigned labels only; anyone can change them). Outside speakers' embeddings are
 * never kept.
 */
export async function suggestSpeakers(meetingId: string) {
  if (!embeddingAvailable()) return;
  const profiles = await attendeeProfiles(meetingId);
  const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, meetingId)).limit(1);
  if (!profiles.length || !rec) return;
  // Separated voices: speaker_N (the shared channel) and mic_N (people at the recorder's microphone).
  const segs = await db.execute<{ speaker_label: string; channel: string; start_ms: number; end_ms: number }>(sql`select s.speaker_label, s.channel, s.start_ms, s.end_ms from transcript_segments s join transcripts t on t.id = s.transcript_id where t.meeting_id = ${meetingId} and s.speaker_label ~ '^(speaker|mic)_[0-9]+$' and not s.is_suppressed order by s.start_ms`);
  const rows = [...segs];
  const vecs: { label: string; vec: number[] }[] = [];
  for (const channel of new Set(rows.map((r) => r.channel))) {
    const file = rec.kind === "upload" ? rec.finalFiles.upload : rec.finalFiles[channel as RecordingChannel];
    if (!file) continue;
    const wav = path.join(recordingDir(m.workspaceId, rec.id), `match-${channel}.wav`);
    try {
      await ffmpeg(["-i", storagePath(file.storage_key), "-vn", "-ac", "1", "-ar", "16000", wav]);
      vecs.push(...(await clusterVectors(wavPcm(await readFile(wav)), rows.filter((r) => r.channel === channel))));
    } finally {
      await rm(wav, { force: true });
    }
  }
  for (const mt of assignProfiles(vecs, profiles)) await nameSpeaker(meetingId, mt.id, mt.label);
}

/** One voice vector per label from up to 40 s of that label's own lines (16 kHz mono PCM); labels with under 1.5 s are left out. */
async function clusterVectors(pcm: Buffer, rows: { label?: string; speaker_label?: string; start_ms: number; end_ms: number }[]): Promise<{ label: string; vec: number[] }[]> {
  const lab = (r: (typeof rows)[number]) => (r.label ?? r.speaker_label)!;
  const vecs: { label: string; vec: number[] }[] = [];
  for (const label of new Set(rows.map(lab))) {
    const parts: Buffer[] = [];
    let have = 0;
    for (const r of rows.filter((x) => lab(x) === label)) {
      if (have >= 40_000) break;
      const piece = pcm.subarray(Math.max(0, Math.round(r.start_ms * 32)) & ~1, Math.round(r.end_ms * 32) & ~1);
      parts.push(piece);
      have += piece.length / 32;
    }
    const e = have >= 1500 ? await embedPcm(Buffer.concat(parts)) : null;
    if (e) vecs.push({ label, vec: e });
  }
  return vecs;
}
