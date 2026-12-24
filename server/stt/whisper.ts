// Local speech engine: whisper.cpp (MIT) kept loaded in `whisper-server` (whisper-server.ts), sherpa-onnx (Apache-2.0)
// for voice-activity detection, speaker embeddings and diarization (sherpa.ts, diarize.ts). Free, no network, no key.
// Live: Silero VAD cuts the stream at pauses (<= 8 s), each piece goes to Whisper (~1.5 s on an M2), and while someone is
// still talking a draft (partial) of the sentence so far appears every 2.5 s. Each piece's speaker embedding is
// clustered on the fly (cluster.ts), so Speaker 1/2/... show live.
// Upload: the same VAD, packed into <= 12 s windows, then whole-file diarization (pyannote) for the speakers.
// Without whisper-server whisper-cli is run per piece (slow: the model reloads each time); without the VAD model the
// stream is cut every 6 s; without the speaker models there are no speaker labels.
// Config (env only): WHISPER_BIN, WHISPER_MODEL, plus the variables in whisper-server.ts, sherpa.ts, diarize.ts.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fromAhead } from './ahead';
import { SpeakerClusters, assignProfiles } from './cluster';
import { assignSpeakers, diarizationAvailable, speakerTurns, splitAtTurns, splitLines } from './diarize';
import { embeddingAvailable, openVad, vadAvailable, type VadSegment } from './sherpa';
import { filterSegments } from './filter';
import { groqEnabled, groqTranscribe } from './groq';
import { sttSettings } from './settings';
import { fasterWhisper, parallel, serverIsRemote, requestFields, serverPossible, serverTranscribe } from './whisper-server';
import { BYTES_PER_MS, SttError, normLang, wavBytes, type FileResult, type Language, type LiveSession, type SpeechProvider, type SttSegment } from './types';

const exec = promisify(execFile);
export { wavBytes };
const THREADS = 4;
const PARTIAL_EVERY_MS = () => Number(process.env.LIVE_PARTIAL_MS) || 2500;
const FALLBACK_PIECE_MS = 6000;
const BATCH_WINDOW_MS = 12_000;
const MIN_PIECE_MS = 400;
const FILE_CHUNK_MS = 10 * 60_000;

export const whisperBin = (env = process.env) => env.WHISPER_BIN || 'whisper-cli';
export const whisperModel = (env = process.env) => env.WHISPER_MODEL ?? '';

const canRun = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
export function cliFound(env = process.env): boolean {
  const bin = whisperBin(env);
  return bin.includes('/') ? canRun(bin) : (env.PATH ?? '').split(path.delimiter).some((d) => d && canRun(path.join(d, bin)));
}
const modelReadable = (env = process.env) => {
  try {
    accessSync(whisperModel(env), constants.R_OK);
    return true;
  } catch {
    return false;
  }
};
/** True when a Whisper server is configured, or the binaries and the model are on this machine. */
export const whisperAvailable = (env = process.env): boolean => serverIsRemote(env) || (modelReadable(env) && (cliFound(env) || serverPossible(env)));

// hinglish: auto-detect, since forcing hi writes the English words in Devanagari.
const LANG: Record<Language, string> = { en: 'en', hi: 'hi', hinglish: 'auto' };

/** whisper-cli arguments for one 16 kHz mono WAV; writes <outBase>.json with millisecond offsets. */
export function buildWhisperArgs(o: { model: string; wav: string; outBase: string; language: Language; threads?: number }): string[] {
  return ['-m', o.model, '-f', o.wav, '-l', LANG[o.language], '-t', String(o.threads ?? THREADS), '-oj', '-of', o.outBase, '-np'];
}

const NOISE = /^[\[(][^\])]*[\])]$/; // [BLANK_AUDIO], (music), [Music]

/** whisper-cli -oj output -> segments. `offsetMs` shifts a piece to its place in the stream. */
export function parseWhisperJson(json: any, offsetMs = 0): SttSegment[] {
  const language = normLang(json?.result?.language);
  const out: SttSegment[] = [];
  for (const t of json?.transcription ?? []) {
    const text = String(t.text ?? '').trim();
    if (!text || NOISE.test(text)) continue;
    out.push({ startMs: offsetMs + Number(t.offsets?.from ?? 0), endMs: offsetMs + Number(t.offsets?.to ?? 0), text, language });
  }
  return out;
}

// As many transcriptions at once as the engine takes (parallel(): one for whisper.cpp, a few pieces of a recording
// for faster-whisper, which runs them on one copy of the model); the rest wait, in order of arrival.
let waiting = 0;
let going = 0;
const line: (() => void)[] = [];
const next = () => {
  while (line.length && going < parallel()) (going++, line.shift()!());
};
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  waiting++;
  const turn = new Promise<void>((go) => line.push(go));
  next();
  return turn.then(fn).finally(() => (waiting--, going--, next()));
};
/** Transcriptions queued or running (live drafts are only made when this is 0). */
export const busy = () => waiting;

/** The PCM payload of a WAV file (walks the chunks; ffmpeg adds a LIST chunk before "data"). */
export function wavPcm(buf: Buffer): Buffer {
  let p = 12;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (id === 'data') return buf.subarray(p + 8, Math.min(buf.length, p + 8 + size));
    p += 8 + size + (size % 2);
  }
  return Buffer.alloc(0);
}

/**
 * Where whole recordings are unpacked while they are transcribed. One folder per install (by its data folder), so that
 * clearing what a killed process left behind never touches another program's files.
 */
export const workDir = () => path.join(tmpdir(), `pbs-work-${createHash('sha256').update(process.env.MEETINGS_DATA_DIR || process.cwd()).digest('hex').slice(0, 12)}`);
async function ownWorkDir() {
  await mkdir(workDir(), { recursive: true, mode: 0o700 });
  return workDir();
}
export const clearWorkDir = () => rm(workDir(), { recursive: true, force: true });

async function runCli(pcm: Buffer, language: Language, offsetMs: number): Promise<SttSegment[]> {
  const dir = await mkdtemp(path.join(await ownWorkDir(), 'pbs-whisper-'));
  const outBase = path.join(dir, 'out');
  try {
    const wav = path.join(dir, 'in.wav');
    await writeFile(wav, wavBytes(pcm));
    await exec(whisperBin(), buildWhisperArgs({ model: whisperModel(), wav, outBase, language }), { timeout: 120_000 + (pcm.length / BYTES_PER_MS) * 2, maxBuffer: 8 * 1024 * 1024 });
    return parseWhisperJson(JSON.parse(await readFile(`${outBase}.json`, 'utf8')), offsetMs);
  } catch (e) {
    const x = e as { killed?: boolean; stderr?: string; message: string };
    throw new SttError(x.killed ? 'timeout' : 'whisper_failed', `Local Whisper failed: ${(x.stderr || x.message).slice(-300)}`, Boolean(x.killed));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * One piece of speech (16 kHz mono PCM) -> text with times, invented lines taken out. The loaded server first; if it
 * can't be reached or started, whisper-cli (slower). Callers do not queue: this does.
 */
export function transcribePcm(pcm: Buffer, language: Language, offsetMs = 0, vocabulary: string[] = [], ctl: Control = {}): Promise<SttSegment[]> {
  return serial(async () => {
    ctl.signal?.throwIfAborted();
    ctl.onStart?.();
    return filterSegments(await transcribeRaw(pcm, language, offsetMs, vocabulary, ctl.signal), vocabulary);
  });
}

/** A file job's handle on its own work: told when the engine is first its, and able to stop it. */
export type Control = { signal?: AbortSignal; onStart?: () => void };

async function transcribeRaw(pcm: Buffer, language: Language, offsetMs: number, vocabulary: string[], signal?: AbortSignal): Promise<SttSegment[]> {
  if (!whisperAvailable()) throw new SttError('not_configured', 'Local Whisper is not set up (scripts/setup-transcription.sh).', false);
  if (serverPossible()) {
    try {
      return await serverTranscribe(wavBytes(pcm), language, offsetMs, vocabulary, signal);
    } catch (e) {
      const code = (e as SttError).code;
      if (!(e instanceof SttError) || (code !== 'whisper_server_failed' && code !== 'whisper_server_down') || serverIsRemote() || !cliFound()) throw e;
      console.warn('[whisper] server unavailable, falling back to whisper-cli:', (e as Error).message.slice(0, 160));
    }
  }
  return runCli(pcm, language, offsetMs);
}

/**
 * A chunk of a recording: Groq when it is switched on and willing, else our own engine. whisper.cpp hears windows of
 * up to 12 s only, so a chunk it takes over from Groq is cut again.
 */
export async function transcribeChunk(pcm: Buffer, language: Language, offsetMs: number, vocabulary: string[], ctl: Control = {}, run = { groq: groqTranscribe, own: transcribePcm }): Promise<SttSegment[]> {
  ctl.signal?.throwIfAborted();
  // Groq only where it beats what the server has: not for Hinglish when the Hinglish model is installed.
  const better = language === 'hinglish' && Boolean(sttSettings(language).model);
  if (!better && (groqEnabled() || run.groq !== groqTranscribe)) {
    const segs = await run.groq(wavBytes(pcm), language, vocabulary, offsetMs, process.env, {}, ctl.signal);
    ctl.signal?.throwIfAborted();
    if (segs) return (ctl.onStart?.(), filterSegments(segs, vocabulary));
  }
  if (fasterWhisper()) return run.own(pcm, language, offsetMs, vocabulary, ctl);
  const out: SttSegment[] = [];
  for (const p of await pieces(pcm)) {
    const slice = pcm.subarray(Math.round(p.startMs * BYTES_PER_MS), Math.round(p.endMs * BYTES_PER_MS));
    if (slice.length >= MIN_PIECE_MS * BYTES_PER_MS) out.push(...(await run.own(Buffer.from(slice), language, offsetMs + p.startMs, vocabulary, ctl)));
  }
  return out;
}

/** How long a recording may take once its transcription has started: 4 times its length, half an hour at least. */
export const fileLimitMs = (durationMs: number) => Number(process.env.PBS_STT_LIMIT_MS) || Math.max(30 * 60_000, 4 * durationMs);

type Span = { startMs: number; endMs: number };
type Word = NonNullable<SttSegment['words']>[number];
const middle = (x: Span) => (x.startMs + x.endMs) / 2;

/** Lines with only the words that `keep` accepts; a line without word times is kept or not by `keepLine`. */
function keepWhere(segs: SttSegment[], keep: (w: Word) => boolean, keepLine: (s: Span) => boolean = keep as (s: Span) => boolean): SttSegment[] {
  return segs.flatMap((s) => {
    if (!s.words?.length) return keepLine(s) ? [s] : [];
    const words = s.words.filter(keep);
    if (words.length === s.words.length) return [s];
    const text = words.map((w) => w.text).join('').trim();
    return text ? [{ ...s, text, words, startMs: words[0].startMs, endMs: words.at(-1)!.endMs }] : [];
  });
}

/** The part of a chunk's lines that belongs between `fromMs` and `toMs`, by each word's middle (pure; tested). */
export const keepBetween = (segs: SttSegment[], fromMs: number, toMs: number) => keepWhere(segs, (x) => middle(x) >= fromMs && middle(x) < toMs);

/** Seconds two neighbouring chunks share. */
export const CHUNK_OVERLAP_MS = 6000;
/** Two decodes of one word may time it this differently. */
const SAME_WORD_MS = 1500;

const bare = (w: Word) => w.text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');

/**
 * Joins the lines so far to the next chunk's, which heard the same few seconds around `cutMs` again. The join is on the
 * longest run of words both wrote (at about the same time): the first keeps up to the end of the run, the second goes on
 * after it, however differently they timed it. With no such run, each word goes by its own time (pure; tested).
 */
export function stitch(before: SttSegment[], after: SttSegment[], cutMs: number): SttSegment[] {
  const near = (w: Word) => Math.abs(middle(w) - cutMs) <= CHUNK_OVERLAP_MS;
  const a = before.flatMap((s) => s.words ?? []).filter(near);
  const b = after.flatMap((s) => s.words ?? []).filter(near);
  let best = { n: 0, i: 0, j: 0, off: 0 };
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++) {
      let n = 0;
      while (i + n < a.length && j + n < b.length && bare(a[i + n]) && bare(a[i + n]) === bare(b[j + n]) && Math.abs(middle(a[i + n]) - middle(b[j + n])) <= SAME_WORD_MS) n++;
      const off = n ? Math.abs(middle(a[i + n - 1]) - cutMs) : 0;
      if (n > best.n || (n && n === best.n && off < best.off)) best = { n, i, j, off };
    }
  if (!best.n) {
    // One of the two may have stepped over the speech at the cut: what the other heard there fills the hole.
    const times = (segs: SttSegment[]) => segs.flatMap((x) => x.words ?? [x]).map(middle);
    const ends = Math.max(0, ...times(before).filter((t) => t < cutMs));
    const starts = Math.min(Infinity, ...times(after).filter((t) => t >= cutMs));
    const until = starts - cutMs > SAME_WORD_MS ? starts : cutMs;
    const from = cutMs - ends > SAME_WORD_MS ? ends : cutMs;
    return [...keepWhere(before, (x) => middle(x) < until), ...keepWhere(after, (x) => (from < cutMs ? middle(x) > from : middle(x) >= cutMs))];
  }
  const tail = new Set(a.slice(best.i + best.n));
  const said = after.flatMap((s) => s.words ?? []);
  const heard = new Set(said.slice(0, said.indexOf(b[best.j + best.n - 1]) + 1));
  return [...keepWhere(before, (w) => !tail.has(w), (x) => middle(x) < cutMs), ...keepWhere(after, (w) => !heard.has(w), (x) => middle(x) >= cutMs)];
}

/** Where finished chunks are kept between tries, and who is told how far it is ("2/6"). */
type Keep = { file?: string; onProgress?: (done: string) => void };

/**
 * The chunk length for `n` chunks at once: the count is a multiple of n, so the last round isn't half empty, and the
 * chunks are about equal. 15 s more than an equal share, because chunkPieces may cut up to 15 s early (pure; tested).
 */
export function chunkMs(totalMs: number, n: number): number {
  if (n <= 1) return FILE_CHUNK_MS;
  const count = n * Math.max(1, Math.ceil(totalMs / (n * (FILE_CHUNK_MS - 15_000))));
  return Math.min(FILE_CHUNK_MS, Math.max(60_000, Math.ceil(totalMs / count) + 15_000));
}

/**
 * A whole 16 kHz mono recording -> lines, in chunks cut at pauses and stitched back together. `n` chunks are decoded
 * at once (one with Groq, which has its own limits), and joined in the recording's order whichever finished first.
 */
export async function transcribeLong(pcm: Buffer, language: Language, vocabulary: string[] = [], run: (pcm: Buffer, language: Language, offsetMs: number, vocabulary: string[]) => Promise<SttSegment[]> = transcribeChunk, maxMs?: number, keep: Keep = {}, n = groqEnabled() ? 1 : parallel()): Promise<SttSegment[]> {
  const chunks = chunkPieces(pcm, maxMs ?? chunkMs(Math.floor(pcm.length / BYTES_PER_MS), n));
  // A long recording's finished chunks go to a file beside its audio (and are removed with it), so a later try, even
  // after a restart, decodes only what is missing.
  const file = chunks.length > 1 ? keep.file : undefined;
  const done: Record<string, SttSegment[]> = file ? await readFile(file, 'utf8').then(JSON.parse).catch(() => ({})) : {};
  const settings = JSON.stringify([language, vocabulary, requestFields(language, vocabulary), groqEnabled()]);
  const got: (SttSegment[] | undefined)[] = [];
  let taken = 0;
  let finished = 0;
  let failed: { error: unknown } | null = null;
  let saved: Promise<unknown> = Promise.resolve();
  // One write at a time, each with all that is finished by then: two at once could leave the older one on disk.
  const save = () => (saved = saved.catch(() => undefined).then(() => writeFile(file!, JSON.stringify(done))));
  const one = async (i: number) => {
    const c = chunks[i];
    const from = Math.max(0, c.startMs - CHUNK_OVERLAP_MS / 2);
    const slice = pcm.subarray(from * BYTES_PER_MS, (c.endMs + CHUNK_OVERLAP_MS / 2) * BYTES_PER_MS);
    if (slice.length < MIN_PIECE_MS * BYTES_PER_MS) return;
    const key = file ? createHash('sha256').update(settings).update(`${from}:`).update(slice).digest('hex') : '';
    let segs = done[key];
    if (!segs) {
      const once = () => run(Buffer.from(slice), language, from, vocabulary);
      // One chunk that failed for a passing reason is tried again alone.
      segs = await once().catch((e) => (e instanceof SttError && e.retryable && e.code !== 'timeout' ? once() : Promise.reject(e)));
      if (file) await (done[key] = segs, save());
    }
    got[i] = segs;
    if (chunks.length > 1) keep.onProgress?.(`${++finished}/${chunks.length}`);
  };
  // After a failure no new chunk is taken; the ones under way finish (and are saved) before the first error is thrown.
  const worker = async () => {
    while (!failed && taken < chunks.length) await one(taken++).catch((error) => void (failed ??= { error }));
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, chunks.length)) }, worker));
  if (failed) throw (failed as { error: unknown }).error;
  let out: SttSegment[] = [];
  for (const [i, segs] of got.entries()) if (segs) out = i ? stitch(out, segs, chunks[i].startMs) : segs;
  return out;
}

/** A hung ffmpeg must not hold the queue: every run has a time limit, and a cancelled job stops its own. */
const ffmpegLimit = (signal?: AbortSignal) => ({ timeout: Number(process.env.PBS_FFMPEG_TIMEOUT_MS) || 15 * 60_000, killSignal: 'SIGKILL' as const, signal });

async function toWav(input: string, audioFilter?: string, signal?: AbortSignal): Promise<{ wav: string; dir: string; pcm: Buffer; durationMs: number }> {
  const dir = await mkdtemp(path.join(await ownWorkDir(), 'pbs-whisper-in-'));
  const wav = path.join(dir, 'in.wav');
  try {
    await exec(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', ...(audioFilter ? ['-af', audioFilter] : []), '-ac', '1', '-ar', '16000', wav], { maxBuffer: 16 * 1024 * 1024, ...ffmpegLimit(signal) });
    const pcm = wavPcm(await readFile(wav));
    return { wav, dir, pcm, durationMs: Math.round(pcm.length / BYTES_PER_MS) };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    if ((e as { killed?: boolean }).killed || signal?.aborted) throw new SttError('timeout', 'Reading this audio took too long.', true);
    throw new SttError('bad_audio', `Couldn't read this audio: ${(e as Error).message.slice(-200)}`, false);
  }
}

export type Piece = { startMs: number; endMs: number };

/** Packs VAD pieces into windows of at most `maxMs`, joining pieces less than `gapMs` apart (pure; tested). */
export function packPieces(pieces: Piece[], maxMs = BATCH_WINDOW_MS, gapMs = 1000): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    const last = out.at(-1);
    if (last && p.startMs - last.endMs <= gapMs && p.endMs - last.startMs <= maxMs) last.endMs = p.endMs;
    else out.push({ ...p });
  }
  return out;
}

/** Speech pieces of a whole recording: Silero VAD when its model is there, else fixed windows. */
async function pieces(pcm: Buffer): Promise<Piece[]> {
  const totalMs = Math.round(pcm.length / BYTES_PER_MS);
  if (vadAvailable()) {
    const found: Piece[] = [];
    const vad = await openVad(`file-${randomUUID()}`, { onSegment: (s) => found.push({ startMs: Math.round(s.startSample / 16), endMs: Math.round(s.startSample / 16 + s.pcm.length / BYTES_PER_MS) }), onSpeech: () => {}, onDied: () => {} }, { embed: false, maxSpeechSec: 10 });
    try {
      // 100 ms frames, like live: the VAD cuts differently (one huge segment) when fed in big blocks
      for (let i = 0; i < pcm.length; i += 3200) vad.feed(pcm.subarray(i, i + 3200));
      await vad.flush();
    } finally {
      vad.close();
    }
    // The VAD notices speech a little late: 0.4 s back before each piece, 0.2 s after, never into the neighbour.
    const padded = found.map((p, i) => ({ startMs: Math.max(found[i - 1]?.endMs ?? 0, p.startMs - 400), endMs: Math.min(found[i + 1]?.startMs ?? totalMs, totalMs, p.endMs + 200) }));
    return packPieces(padded);
  }
  const out: Piece[] = [];
  for (let s = 0; s < totalMs; s += BATCH_WINDOW_MS) out.push({ startMs: s, endMs: Math.min(totalMs, s + BATCH_WINDOW_MS) });
  return out;
}

/**
 * faster-whisper finds the speech itself (its own VAD) and pads every request to 30 s, so 12 s windows are 4 times
 * slower than long audio. A recording goes to it in 10-minute chunks (19 MB a request, whatever the meeting's length),
 * each cut at the quietest 0.1 s of its last 15 s so no word is split (pure; tested).
 */
export function chunkPieces(pcm: Buffer, maxMs = FILE_CHUNK_MS, searchMs = 15_000): Piece[] {
  const totalMs = Math.floor(pcm.length / BYTES_PER_MS);
  const out: Piece[] = [];
  for (let s = 0; s < totalMs; ) {
    let e = Math.min(totalMs, s + maxMs);
    if (e < totalMs) {
      let best = Infinity;
      for (let t = Math.max(s, s + maxMs - searchMs); t + 100 <= s + maxMs; t += 100) {
        let sum = 0;
        for (let i = t * BYTES_PER_MS; i < (t + 100) * BYTES_PER_MS; i += 2) sum += Math.abs(pcm.readInt16LE(i));
        if (sum <= best) (best = sum), (e = t + 50); // ties (a muted mic): the latest, for the longest chunk
      }
    }
    out.push({ startMs: s, endMs: e });
    s = e;
  }
  return out;
}

export function createWhisper(): SpeechProvider {
  const jobs = new Map<string, { result: Promise<FileResult>; abort: AbortController; startedAt?: number; durationMs?: number; progress?: string }>();

  return {
    id: 'whisper',
    capabilities: () => ({ live: true, batch: true, languages: ['en', 'hi', 'hinglish'], diarization: diarizationAvailable() || embeddingAvailable(), maxLiveMinutes: 360 }),

    async openLiveSession({ language, speakers, profiles }) {
      if (!whisperAvailable()) throw new SttError('not_configured', 'Local Whisper is not installed on this server.', false);
      let onPartial: (t: string, ms: number) => void = () => {};
      let onFinal: (s: SttSegment[]) => void = () => {};
      let onError: (e: SttError) => void = () => {};
      let onClose: (i: { clean: boolean }) => void = () => {};
      let onMatch: (label: string, profileId: string, sim: number) => void = () => {};
      const clusters = speakers && embeddingAvailable() ? new SpeakerClusters() : null;
      const matched = new Map<string, string>(); // label -> profile id
      let closed = false;
      let work: Promise<unknown> = Promise.resolve();
      let epoch = 0; // bumps at every finished piece: a draft made for an earlier one is dropped
      let fed = 0; // samples given to the VAD
      let ring = Buffer.alloc(0); // recent audio, for drafts
      let ringStart = 0;
      let speakingSince: number | null = null;
      let lastDraftAt = 0;
      let drafting = false;
      let lastDraftMs = 0; // a slow draft (Hindi) is not repeated for the same piece: it would hold up the final text
      let fallback = Buffer.alloc(0); // no-VAD mode: audio since the last cut
      let fallbackStart = 0;
      let lastEnd = 0; // sample where the previous piece ended

      const fail = (e: unknown) => onError(e instanceof SttError ? e : new SttError('whisper_failed', String((e as Error)?.message), true));
      const end = () => {
        if (closed) return;
        closed = true;
        vad?.close();
        onClose({ clean: true });
      };

      const piece = (vseg: VadSegment) => {
        epoch++;
        lastDraftMs = 0;
        // The VAD notices speech a little late: give Whisper back up to 0.4 s before the cut so first words are not lost.
        const padFrom = Math.max(vseg.startSample - 6400, lastEnd, ringStart);
        const seg: VadSegment = padFrom < vseg.startSample && ring.length >= (vseg.startSample - ringStart) * 2 ? { ...vseg, startSample: padFrom, pcm: Buffer.concat([ring.subarray((padFrom - ringStart) * 2, (vseg.startSample - ringStart) * 2), vseg.pcm]) } : vseg;
        const endSample = seg.startSample + seg.pcm.length / 2;
        lastEnd = endSample;
        if (speakingSince !== null) (speakingSince = endSample), (lastDraftAt = endSample);
        const startMs = Math.round(seg.startSample / 16);
        const ms = Math.round(seg.pcm.length / BYTES_PER_MS);
        if (ms < MIN_PIECE_MS) return;
        const who = clusters ? clusters.assign(seg.emb, ms).label : undefined; // in arrival order, before the (queued) transcription
        if (clusters && profiles?.length) {
          const free = profiles.filter((p) => ![...matched.values()].includes(p.id));
          const strong = clusters.centroids().filter((c) => c.weightMs >= 3000 && !matched.has(c.label));
          for (const m of assignProfiles(strong, free)) (matched.set(m.label, m.id), onMatch(m.label, m.id, m.sim));
        }
        work = work.then(async () => {
          const segs = await transcribePcm(seg.pcm, language, startMs);
          if (segs.length && !closed) onFinal(segs.map((s) => ({ ...s, speaker: who })));
        }).catch(fail);
      };

      const draft = () => {
        if (speakingSince === null || drafting || busy() > 0 || lastDraftMs > 1800 || fed - lastDraftAt < (PARTIAL_EVERY_MS() * 16)) return;
        const from = Math.max(speakingSince, ringStart);
        const pcm = ring.subarray((from - ringStart) * 2);
        if (pcm.length < MIN_PIECE_MS * BYTES_PER_MS) return;
        drafting = true;
        lastDraftAt = fed;
        const ep = epoch;
        const t0 = Date.now();
        transcribePcm(Buffer.from(pcm), language, 0)
          .then((segs) => ep === epoch && !closed && segs.length && onPartial(segs.map((s) => s.text).join(' '), Math.round(from / 16)))
          .catch(() => undefined) // a missed draft is harmless
          .finally(() => ((drafting = false), (lastDraftMs = Date.now() - t0)));
      };

      let vad: Awaited<ReturnType<typeof openVad>> | null = null;
      if (vadAvailable()) {
        try {
          vad = await openVad(`live-${randomUUID()}`, {
            onSegment: piece,
            onSpeech: (speaking, at) => {
              if (speaking) (speakingSince = Math.max(0, at - 9600)), (lastDraftAt = speakingSince);
              else speakingSince = null;
            },
            onDied: () => fail(new SttError('sherpa_failed', 'The voice-activity helper stopped.', true)),
          }, { embed: Boolean(clusters), maxSpeechSec: 8 });
        } catch (e) {
          console.warn('[whisper] voice-activity detection unavailable, cutting every 6 s:', (e as Error).message.slice(0, 160));
        }
      }

      const session: LiveSession = {
        sendAudio(pcm) {
          if (closed) return;
          const b = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
          if (vad) {
            vad.feed(pcm);
            ring = Buffer.concat([ring, b]);
            fed += b.length / 2;
            // keep the current sentence (or the last 3 s of quiet) so a draft can start at its beginning
            const keepFrom = speakingSince !== null ? speakingSince : fed - 48_000;
            const drop = Math.max(0, keepFrom - 4000 - ringStart);
            if (drop > 0) (ring = ring.subarray(drop * 2)), (ringStart += drop);
            draft();
          } else {
            fallback = Buffer.concat([fallback, b]);
            if (fallback.length >= FALLBACK_PIECE_MS * BYTES_PER_MS) {
              piece({ startSample: fallbackStart, pcm: fallback, emb: null });
              fallbackStart += fallback.length / 2;
              fallback = Buffer.alloc(0);
            }
          }
        },
        onPartial: (cb) => void (onPartial = cb),
        onFinal: (cb) => void (onFinal = cb),
        onError: (cb) => void (onError = cb),
        onClose: (cb) => void (onClose = cb),
        onSpeakerMatch: (cb) => void (onMatch = cb),
        async finish() {
          if (closed) return;
          if (vad) await vad.flush().catch(fail);
          else if (fallback.length) piece({ startSample: fallbackStart, pcm: fallback, emb: null });
          await work;
          end();
        },
        close: end,
      };
      return session;
    },

    async transcribeFile({ filePath, language, diarize: wantSpeakers, vocabulary = [], expectedSpeakers, ahead: aheadFile, turns: turnsFile }) {
      const jobId = randomUUID();
      const job = { abort: new AbortController() } as { result: Promise<FileResult>; abort: AbortController; startedAt?: number; durationMs?: number; progress?: string };
      const ctl: Control = { signal: job.abort.signal, onStart: () => void (job.startedAt ??= Date.now()) };
      jobs.set(jobId, job);
      job.result = (async (): Promise<FileResult> => {
          const { wav, dir, pcm, durationMs } = await toWav(filePath, sttSettings(language).audioFilter, ctl.signal);
          job.durationMs = durationMs;
          try {
            let segments: SttSegment[] = [];
            const long = (sound: Buffer) => transcribeLong(sound, language, vocabulary, (c, l, o, v) => transcribeChunk(c, l, o, v, ctl), undefined, { file: `${filePath}.parts.json`, onProgress: (p) => void (job.progress = p) });
            // What was transcribed while the recording ran is taken as it is; only the rest is left to do.
            const ahead = await fromAhead(pcm, language, aheadFile);
            if (ahead) segments = await ahead.lines(long);
            else if (fasterWhisper() || groqEnabled()) segments = await long(pcm);
            else
              for (const p of await pieces(pcm)) {
                const slice = pcm.subarray(Math.round(p.startMs * 32), Math.round(p.endMs * 32));
                if (slice.length >= MIN_PIECE_MS * BYTES_PER_MS) segments.push(...(await transcribePcm(Buffer.from(slice), language, p.startMs, vocabulary, ctl)));
              }
            segments = splitLines(segments);
            if (wantSpeakers && diarizationAvailable() && segments.length) {
              // Separation gets a clock of its own: on a slow server it takes about as long as the recording, and must
              // not cost the finished transcript.
              job.startedAt = Date.now();
              try {
                const turns = (await ahead?.turns(expectedSpeakers, job.abort.signal)) ?? (await speakerTurns(wav, durationMs, { expected: expectedSpeakers, signal: job.abort.signal }));
                if (turnsFile) await writeFile(turnsFile, JSON.stringify(turns)).catch(() => undefined);
                return { state: 'done', segments: assignSpeakers(splitAtTurns(segments, turns), turns) };
              } catch (e) {
                console.warn('[whisper] speaker separation failed, transcript has no speakers:', (e as Error).message.slice(0, 200)); // ponytail: swallow; text matters more than labels
              }
            }
            return { state: 'done', segments };
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        })().catch((e): FileResult => ({ state: 'failed', error: e instanceof SttError ? e : new SttError('whisper_failed', String(e?.message), false) }));
      return { jobId };
    },

    async getFileResult(jobId) {
      const j = jobs.get(jobId);
      if (!j) return { state: 'failed', error: new SttError('job_lost', 'Unknown job', true) };
      const r = await Promise.race([j.result, Promise.resolve(null)]);
      if (!r) return { state: 'pending', queued: !j.startedAt, startedAt: j.startedAt, durationMs: j.durationMs, progress: j.progress };
      jobs.delete(jobId); // the transcript is not kept in memory once read
      return r;
    },

    cancel(jobId) {
      jobs.get(jobId)?.abort.abort();
      jobs.delete(jobId);
    },
  };
}
