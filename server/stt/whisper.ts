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
import { randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { SpeakerClusters, assignProfiles } from './cluster';
import { assignSpeakers, diarizationAvailable, diarize } from './diarize';
import { embeddingAvailable, openVad, vadAvailable, type VadSegment } from './sherpa';
import { fasterWhisper, serverIsRemote, serverPossible, serverTranscribe } from './whisper-server';
import { BYTES_PER_MS, SttError, normLang, type FileResult, type Language, type LiveSession, type SpeechProvider, type SttSegment } from './types';

const exec = promisify(execFile);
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

// One transcription at a time: a meeting-sized model on a shared server shouldn't run twice at once.
let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  waiting++;
  const p = queue.then(fn, fn).finally(() => waiting--);
  queue = p.catch(() => undefined);
  return p;
};
/** Transcriptions queued or running (live drafts are only made when this is 0). */
export const busy = () => waiting;

/** Standard 44-byte-header WAV around 16 kHz mono PCM. */
export function wavBytes(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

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

async function runCli(pcm: Buffer, language: Language, offsetMs: number): Promise<SttSegment[]> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pbs-whisper-'));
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
 * One piece of speech (16 kHz mono PCM) -> text with times. The loaded server first; if it can't be reached or started,
 * whisper-cli (slower). Callers do not queue: this does.
 */
/** Whisper sometimes repeats the last line of a short piece; an identical neighbour is dropped. */
export const dropRepeats = (segs: SttSegment[]) => segs.filter((s, i) => i === 0 || s.text !== segs[i - 1].text);

export function transcribePcm(pcm: Buffer, language: Language, offsetMs = 0): Promise<SttSegment[]> {
  return serial(async () => dropRepeats(await transcribeRaw(pcm, language, offsetMs)));
}

async function transcribeRaw(pcm: Buffer, language: Language, offsetMs: number): Promise<SttSegment[]> {
    if (!whisperAvailable()) throw new SttError('not_configured', 'Local Whisper is not set up (scripts/setup-transcription.sh).', false);
    if (serverPossible()) {
      try {
        return await serverTranscribe(wavBytes(pcm), language, offsetMs);
      } catch (e) {
        const code = (e as SttError).code;
        if (!(e instanceof SttError) || (code !== 'whisper_server_failed' && code !== 'whisper_server_down') || serverIsRemote() || !cliFound()) throw e;
        console.warn('[whisper] server unavailable, falling back to whisper-cli:', (e as Error).message.slice(0, 160));
      }
    }
    return runCli(pcm, language, offsetMs);
}

async function toWav(input: string): Promise<{ wav: string; dir: string; pcm: Buffer; durationMs: number }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pbs-whisper-in-'));
  const wav = path.join(dir, 'in.wav');
  try {
    await exec(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', wav], { maxBuffer: 16 * 1024 * 1024 });
    const pcm = wavPcm(await readFile(wav));
    return { wav, dir, pcm, durationMs: Math.round(pcm.length / BYTES_PER_MS) };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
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
  const jobs = new Map<string, Promise<FileResult>>();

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

    async transcribeFile({ filePath, language, diarize: wantSpeakers }) {
      const jobId = randomUUID();
      jobs.set(
        jobId,
        (async (): Promise<FileResult> => {
          const { wav, dir, pcm, durationMs } = await toWav(filePath);
          try {
            const segments: SttSegment[] = [];
            for (const p of fasterWhisper() ? chunkPieces(pcm) : await pieces(pcm)) {
              const slice = pcm.subarray(Math.round(p.startMs * 32), Math.round(p.endMs * 32));
              if (slice.length >= MIN_PIECE_MS * BYTES_PER_MS) segments.push(...(await transcribePcm(Buffer.from(slice), language, p.startMs)));
            }
            if (wantSpeakers && diarizationAvailable() && segments.length) {
              try {
                return { state: 'done', segments: assignSpeakers(segments, await diarize(wav, durationMs)) };
              } catch (e) {
                console.warn('[whisper] speaker separation failed, transcript has no speakers:', (e as Error).message.slice(0, 200)); // ponytail: swallow; text matters more than labels
              }
            }
            return { state: 'done', segments };
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        })().catch((e): FileResult => ({ state: 'failed', error: e instanceof SttError ? e : new SttError('whisper_failed', String(e?.message), false) })),
      );
      return { jobId };
    },

    async getFileResult(jobId) {
      const j = jobs.get(jobId);
      if (!j) return { state: 'failed', error: new SttError('job_lost', 'Unknown job', true) };
      const r = await Promise.race([j, Promise.resolve(null)]);
      return r ?? { state: 'pending' };
    },
  };
}
