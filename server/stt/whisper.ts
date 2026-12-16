// Local Whisper adapter: whisper.cpp (MIT) run as a child process on this server. Free, no network, no key.
// Config (env only): WHISPER_BIN (default: whisper-cli on PATH), WHISPER_MODEL (path to the ggml .bin). Speakers: see diarize.ts.
// Whisper has no diarization; live text arrives in ~20 s pieces (it is a batch model), one transcription at a time.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { assignSpeakers, diarizationAvailable, diarize } from './diarize';
import { BYTES_PER_MS, SttError, normLang, type FileResult, type Language, type LiveSession, type SpeechProvider, type SttSegment } from './types';

const exec = promisify(execFile);
const LIVE_PIECE_MS = 20_000;
const THREADS = 4;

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
/** True when the binary resolves (absolute path or on PATH) and the model file exists. */
export function whisperAvailable(env = process.env): boolean {
  const bin = whisperBin(env);
  const found = bin.includes('/') ? canRun(bin) : (env.PATH ?? '').split(path.delimiter).some((d) => d && canRun(path.join(d, bin)));
  try {
    accessSync(whisperModel(env), constants.R_OK);
  } catch {
    return false;
  }
  return found;
}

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
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const p = queue.then(fn, fn);
  queue = p.catch(() => undefined);
  return p;
};

async function runWhisper(wav: string, language: Language, durationMs: number, offsetMs = 0): Promise<SttSegment[]> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pbs-whisper-'));
  const outBase = path.join(dir, 'out');
  try {
    if (!whisperAvailable()) throw new SttError('not_configured', 'Local Whisper needs whisper-cli and a model file (WHISPER_BIN, WHISPER_MODEL).', false);
    await exec(whisperBin(), buildWhisperArgs({ model: whisperModel(), wav, outBase, language }), { timeout: 120_000 + durationMs * 2, maxBuffer: 8 * 1024 * 1024 });
    return parseWhisperJson(JSON.parse(await readFile(`${outBase}.json`, 'utf8')), offsetMs);
  } catch (e) {
    if (e instanceof SttError) throw e;
    const x = e as { killed?: boolean; stderr?: string; message: string };
    throw new SttError(x.killed ? 'timeout' : 'whisper_failed', `Local Whisper failed: ${(x.stderr || x.message).slice(-300)}`, Boolean(x.killed));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function wavBytes(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function toWav(input: string): Promise<{ wav: string; dir: string; durationMs: number }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pbs-whisper-in-'));
  const wav = path.join(dir, 'in.wav');
  try {
    await exec(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', wav], { maxBuffer: 16 * 1024 * 1024 });
    return { wav, dir, durationMs: Math.max(0, Math.round(((await readFile(wav)).length - 44) / BYTES_PER_MS)) };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw new SttError('bad_audio', `Couldn't read this audio: ${(e as Error).message.slice(-200)}`, false);
  }
}

export function createWhisper(): SpeechProvider {
  const jobs = new Map<string, Promise<FileResult>>();

  return {
    id: 'whisper',
    capabilities: () => ({ live: true, batch: true, languages: ['en', 'hi', 'hinglish'], diarization: diarizationAvailable(), maxLiveMinutes: 360 }),

    async openLiveSession({ language }) {
      if (!whisperAvailable()) throw new SttError('not_configured', 'Local Whisper is not installed on this server.', false);
      let onFinal: (s: SttSegment[]) => void = () => {};
      let onError: (e: SttError) => void = () => {};
      let onClose: (i: { clean: boolean }) => void = () => {};
      let buf: Buffer[] = [];
      let bufMs = 0;
      let doneMs = 0; // stream position of the first sample in `buf`
      let closed = false;
      let work: Promise<unknown> = Promise.resolve();

      const flush = () => {
        const pcm = Buffer.concat(buf);
        const base = doneMs;
        const ms = Math.round(pcm.length / BYTES_PER_MS);
        buf = [];
        bufMs = 0;
        doneMs += ms;
        if (ms < 500) return;
        work = work.then(() =>
          serial(async () => {
            const dir = await mkdtemp(path.join(tmpdir(), 'pbs-whisper-live-'));
            try {
              const wav = path.join(dir, 'p.wav');
              await writeFile(wav, wavBytes(pcm));
              const segs = await runWhisper(wav, language, ms, base);
              if (segs.length && !closed) onFinal(segs);
            } finally {
              await rm(dir, { recursive: true, force: true });
            }
          }).catch((e) => onError(e instanceof SttError ? e : new SttError('whisper_failed', String(e?.message), true))),
        );
      };
      const end = () => {
        if (closed) return;
        closed = true;
        onClose({ clean: true });
      };
      const session: LiveSession = {
        sendAudio(pcm) {
          if (closed) return;
          buf.push(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
          bufMs += pcm.byteLength / BYTES_PER_MS;
          if (bufMs >= LIVE_PIECE_MS) flush();
        },
        onPartial: () => {},
        onFinal: (cb) => void (onFinal = cb),
        onError: (cb) => void (onError = cb),
        onClose: (cb) => void (onClose = cb),
        async finish() {
          if (closed) return;
          flush();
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
        serial(async () => {
          const { wav, dir, durationMs } = await toWav(filePath);
          try {
            const segments = await runWhisper(wav, language, durationMs);
            if (wantSpeakers && diarizationAvailable() && segments.length) {
              try {
                return { state: 'done', segments: assignSpeakers(segments, await diarize(wav, durationMs)) } as FileResult;
              } catch (e) {
                console.warn('[whisper] speaker separation failed, transcript has no speakers:', (e as Error).message.slice(0, 200)); // ponytail: swallow; text matters more than labels
              }
            }
            return { state: 'done', segments } as FileResult;
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        }).catch((e): FileResult => ({ state: 'failed', error: e instanceof SttError ? e : new SttError('whisper_failed', String(e?.message), false) })),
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

/** Settings "Test": 2 s of generated tone through the whole path (ffmpeg, whisper-cli, model). Passing means it runs without crashing. */
export async function testWhisper(): Promise<{ ok: boolean; message: string }> {
  if (!whisperAvailable()) return { ok: false, message: 'Not set up: whisper-cli or the model file was not found (WHISPER_BIN, WHISPER_MODEL).' };
  const dir = await mkdtemp(path.join(tmpdir(), 'pbs-whisper-test-'));
  const t0 = Date.now();
  try {
    const wav = path.join(dir, 't.wav');
    await exec(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=16000', '-ac', '1', wav]);
    await serial(() => runWhisper(wav, 'en', 2000));
    return { ok: true, message: `Works: transcribed a 2-second test sound in ${((Date.now() - t0) / 1000).toFixed(1)} s.` };
  } catch (e) {
    return { ok: false, message: (e as Error).message.slice(0, 300) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
