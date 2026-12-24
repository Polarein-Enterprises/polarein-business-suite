// Keeps the Whisper model loaded: whisper.cpp's bundled `whisper-server` (MIT) runs as one long-lived local process.
// Whoever needs it first starts it (the collab/worker process in production); anyone else on the machine finds it on
// the same port, so there is one instance per machine. If it dies the next call starts it again. WHISPER_SERVER_URL
// points at a server on another machine instead (then nothing is started here).
// WHISPER_ENGINE=faster-whisper: the program is docker/stt-faster-whisper/server.py (same HTTP API, same arguments) and
// WHISPER_MODEL is its model folder. A server started here stops WHISPER_IDLE_MS (2 min) after its last request, so
// nothing speech-related runs between meetings.
// Env: WHISPER_SERVER_BIN (default: whisper-server next to WHISPER_BIN / on PATH), WHISPER_SERVER_PORT (8178),
// WHISPER_SERVER_URL, WHISPER_THREADS (4; for faster-whisper the total, shared by its decodes), WHISPER_AUDIO_CTX (640 =
// windows up to ~12 s; 1500 = full 30 s, slower), WHISPER_PARALLEL (faster-whisper only: pieces of a recording decoded at
// once; default the machine's cores, 4 at most, and 1 for a server on another machine. whisper.cpp always takes one).
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { accessSync, constants } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { sttSettings } from './settings';
import { SttError, isDevanagari, normLang, type Language, type SttSegment } from './types';

const canRun = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const onPath = (bin: string, env = process.env) => (env.PATH ?? '').split(path.delimiter).some((d) => d && canRun(path.join(d, bin)));

export const serverUrl = (env = process.env) => env.WHISPER_SERVER_URL?.replace(/\/+$/, '') || `http://127.0.0.1:${env.WHISPER_SERVER_PORT || 8178}`;
export const fasterWhisper = (env = process.env) => env.WHISPER_ENGINE === 'faster-whisper';
export const serverIsRemote = (env = process.env) => Boolean(env.WHISPER_SERVER_URL);
export function serverBin(env = process.env): string | null {
  if (env.WHISPER_SERVER_BIN) return canRun(env.WHISPER_SERVER_BIN) ? env.WHISPER_SERVER_BIN : null;
  if (env.WHISPER_BIN?.includes('/')) {
    const sibling = path.join(path.dirname(env.WHISPER_BIN), 'whisper-server');
    if (canRun(sibling)) return sibling;
  }
  return onPath('whisper-server', env) ? 'whisper-server' : null;
}
/** A server is usable when one is configured remotely, or we have its binary and the model. */
export const serverPossible = (env = process.env) => serverIsRemote(env) || Boolean(serverBin(env) && env.WHISPER_MODEL);

/** Recordings are transcribed while they run (ahead.ts): with faster-whisper; PBS_AHEAD=0 goes back to all of it after Stop. */
export const aheadOn = (env = process.env) => env.PBS_AHEAD !== '0' && fasterWhisper(env) && !env.GROQ_API_KEY?.trim() && !env.STT_AUDIO_FILTER;

/**
 * How many requests the engine takes at once. whisper.cpp: one. A remote faster-whisper: one unless WHISPER_PARALLEL says
 * what it was started with. One too when recordings are transcribed while they run: such a piece is short, and one request
 * with all threads is quicker than four with one each, of which three wait for the slowest (SPEECH-BENCHMARK.md section 13).
 */
export function parallel(env = process.env): number {
  if (!fasterWhisper(env)) return 1;
  if (/^[1-9]\d*$/.test(env.WHISPER_PARALLEL ?? '')) return Number(env.WHISPER_PARALLEL);
  return serverIsRemote(env) || aheadOn(env) ? 1 : Math.min(4, availableParallelism());
}

/** `workers` is for faster-whisper only: whisper-server doesn't know the flag. */
export const buildServerArgs = (o: { model: string; port: number; threads?: number; audioCtx?: number; workers?: number }) => [
  '-m', o.model, '--host', '127.0.0.1', '--port', String(o.port), '-t', String(o.threads ?? 4), '-l', 'auto', '-ac', String(o.audioCtx ?? 640), '-sns', '-nth', '0.6',
  ...(o.workers ? ['--workers', String(o.workers)] : []),
];

let proc: ChildProcess | null = null;
const running = (p: ChildProcess) => p.exitCode === null && p.signalCode === null && p.pid !== undefined;
let starting: Promise<void> | null = null;
export const serverStats = { starts: 0, lastStartMs: 0, lastError: '' };

async function alive(url = serverUrl()): Promise<boolean> {
  try {
    return (await fetch(`${url}/`, { signal: AbortSignal.timeout(2000) })).status < 500;
  } catch {
    return false;
  }
}

const MIN_MEMORY = 3 * 1024 ** 3;
const NO_MEMORY = "not enough memory for the speech engine";

/** The container's memory limit in bytes; Infinity outside a limited container. */
export function memoryLimit(file = process.env.PBS_MEMORY_LIMIT_FILE || '/sys/fs/cgroup/memory.max'): number {
  try {
    return Number(readFileSync(file, 'utf8').trim()) || Infinity; // "max" is no limit
  } catch {
    return Infinity;
  }
}

/** Resolves when a server answers; starts one first if needed. Concurrent callers share one start. */
export function ensureServer(env = process.env): Promise<void> {
  if (starting) return starting;
  starting = (async () => {
    if (await alive(serverUrl(env))) return;
    if (serverIsRemote(env)) throw new SttError('whisper_server_down', `The Whisper server at ${serverUrl(env)} does not answer.`, true);
    const bin = serverBin(env);
    if (!bin || !env.WHISPER_MODEL) throw new SttError('not_configured', 'whisper-server or the model is missing (WHISPER_SERVER_BIN, WHISPER_MODEL).', false);
    const limit = memoryLimit();
    if (limit < MIN_MEMORY) throw new SttError('not_enough_memory', NO_MEMORY, false);
    // Our own server runs but was slow to answer (several decodes at once): wait for it. A second one would load a
    // second model and leave this one running with nobody to stop it. One that stays silent is ended.
    const ours = proc;
    if (ours) {
      for (const end = Date.now() + 60_000; running(ours) && Date.now() < end; ) {
        await new Promise((r) => setTimeout(r, 250));
        if (await alive(serverUrl(env))) return;
      }
      ours.kill();
      if (proc === ours) proc = null;
    }
    const t0 = Date.now();
    const port = Number(env.WHISPER_SERVER_PORT || 8178);
    const p = spawn(bin, buildServerArgs({ model: env.WHISPER_MODEL, port, threads: Number(env.WHISPER_THREADS) || 4, audioCtx: Number(env.WHISPER_AUDIO_CTX) || 640, ...(fasterWhisper(env) ? { workers: parallel(env) } : {}) }), { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr?.on('data', (d) => (err = (err + d).slice(-600)));
    // 'error' too: a program that can't be started never exits, and must not stay as "ours".
    const gone = () => void (proc === p && (proc = null));
    p.on('exit', gone).on('error', gone);
    proc = p;
    // Port taken by someone else's instance: they won the race; use theirs. Otherwise wait for the model to load.
    // The model is loaded before the server answers: about a minute on a busy 4-core server, more on a smaller one.
    // A process that dies ends the wait at once.
    const until = t0 + (Number(env.WHISPER_START_TIMEOUT_MS) || 10 * 60_000);
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 250));
      if (await alive(serverUrl(env))) {
        serverStats.starts++;
        serverStats.lastStartMs = Date.now() - t0;
        return;
      }
      if (!running(p)) break;
    }
    serverStats.lastError = err.slice(-300);
    p.kill();
    throw new SttError('whisper_server_failed', `whisper-server did not start: ${err.slice(-200) || 'timed out'}`, true);
  })().finally(() => (starting = null));
  return starting;
}

export function stopServer() {
  proc?.kill();
  proc = null;
}
let active = 0;
let idle: NodeJS.Timeout | null = null;
/** Called around every request: the last one out starts the idle clock (WHISPER_IDLE_MS, 0 = keep running). */
function used(delta: 1 | -1, env = process.env) {
  active += delta;
  if (idle) clearTimeout(idle);
  idle = null;
  const ms = Number(env.WHISPER_IDLE_MS ?? 120_000);
  if (active === 0 && ms > 0) idle = setTimeout(stopServer, ms).unref();
}
export const serverPid = () => proc?.pid ?? null;

const LANG_CODE: Record<string, string> = { english: 'en', hindi: 'hi' };
const NOISE = /^[\[(][^\])]*[\])]$/; // [BLANK_AUDIO], (music)

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** whisper-server verbose_json -> segments (seconds -> ms, shifted by offsetMs). */
// The Roman-Hinglish fine-tune writes "nan" (with high probability, so confidence can't catch it) where there is
// silence, once or in a run: "teacher.nannannan". The name "Nan" stays.
const NAN = /(?<![\p{L}\p{N}])(?:nan)+(?![\p{L}\p{N}])/gu;
const noNan = (t: unknown) => String(t ?? '').replace(NAN, '');

export function parseServerJson(json: any, offsetMs = 0): SttSegment[] {
  const raw = String(json?.language ?? '').toLowerCase();
  const language = LANG_CODE[raw] ?? normLang(raw);
  const at = (sec: unknown) => offsetMs + Math.round(Number(sec ?? 0) * 1000);
  const out: SttSegment[] = [];
  const segs: any[] = Array.isArray(json?.segments) && json.segments.length ? json.segments : json?.text ? [{ text: json.text, start: 0, end: json.duration ?? 0 }] : [];
  for (const s of segs) {
    const text = noNan(s.text).trim();
    if (!text || NOISE.test(text)) continue;
    const words = Array.isArray(s.words) && s.words.length ? s.words.map((w: any) => ({ startMs: at(w.start), endMs: at(w.end), text: noNan(w.word) })).filter((w: { text: string }) => w.text.trim()) : undefined;
    // A piece Whisper started without a leading space continues the previous line (it split inside a word).
    const prev = out.at(-1);
    if (prev && !/^\s/.test(String(s.text))) {
      prev.text += text;
      prev.endMs = at(s.end);
      const more = (s.words ?? []).filter((w: any) => (num(w.probability) ?? 1) < 0.5).map((w: any) => String(w.word ?? '').trim());
      if (more.length) prev.unsure = [...(prev.unsure ?? []), ...more];
      prev.words = prev.words && words ? [...prev.words, ...words] : undefined;
      continue;
    }
    const unsure: string[] = (Array.isArray(s.words) ? s.words : []).filter((w: any) => (num(w.probability) ?? 1) < 0.5).map((w: any) => String(w.word ?? '').trim());
    const logprob = num(s.avg_logprob);
    out.push({
      startMs: at(s.start), endMs: at(s.end), text,
      language: isDevanagari(text) ? 'hi' : language,
      ...(logprob === undefined ? {} : { confidence: Math.min(1, Math.exp(logprob)) }),
      ...(num(s.no_speech_prob) === undefined ? {} : { noSpeechProb: num(s.no_speech_prob) }),
      ...(num(s.compression_ratio) === undefined ? {} : { compressionRatio: num(s.compression_ratio) }),
      ...(words ? { words } : {}),
      ...(unsure.length ? { unsure } : {}),
    });
  }
  return out;
}

/** The fields one request sends: faster-whisper takes the whole configuration, whisper.cpp only what it knows. */
export function requestFields(language: Language, vocabulary: string[] = [], env = process.env): Record<string, string> {
  const { model, decode } = sttSettings(language, env);
  if (!fasterWhisper(env)) return { response_format: 'verbose_json', temperature: '0.0', language: decode.language };
  const { hint, temperature, vad_parameters, ...rest } = decode;
  const fields: Record<string, string> = { response_format: 'verbose_json', temperature: temperature.join(',') };
  for (const [k, v] of Object.entries(rest)) if (v !== undefined) fields[k] = String(v);
  if (vad_parameters) fields.vad_parameters = JSON.stringify(vad_parameters);
  if (model) fields.model = model;
  if (hint !== 'none' && vocabulary.length) fields[hint] = vocabulary.map((t) => t.replace(/,/g, ' ')).join(', ');
  return fields;
}

/**
 * A form POST with no limit of its own, only the caller's signal. fetch can't be used for a decode: it gives up when
 * the answer hasn't started after 300 s, and ten minutes of audio takes longer than that on a slow or busy server.
 */
async function postForm(url: string, form: FormData, signal: AbortSignal): Promise<{ status: number; text: string }> {
  const packed = new Response(form);
  const body = Buffer.from(await packed.arrayBuffer());
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('https:') ? httpsRequest : httpRequest)(url, { method: 'POST', headers: { 'content-type': packed.headers.get('content-type')!, 'content-length': body.length }, signal }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString() }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** One 16 kHz mono WAV through the loaded model. Retries once if the server went away. Up to parallel() of these run at once. */
export async function serverTranscribe(wav: Buffer, language: Language, offsetMs = 0, vocabulary: string[] = [], signal?: AbortSignal): Promise<SttSegment[]> {
  used(1);
  try {
    return await send(wav, language, offsetMs, vocabulary, signal);
  } finally {
    used(-1);
  }
}

async function send(wav: Buffer, language: Language, offsetMs: number, vocabulary: string[], signal?: AbortSignal): Promise<SttSegment[]> {
  for (let attempt = 0; ; attempt++) {
    await ensureServer();
    const mine = proc; // several requests share one server: only the one this request went to may be ended for it
    try {
      const form = new FormData();
      form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'a.wav');
      for (const [k, v] of Object.entries(requestFields(language, vocabulary))) form.set(k, v);
      const res = await postForm(`${serverUrl()}/inference`, form, AbortSignal.any([AbortSignal.timeout(300_000 + Math.round(wav.length / 4)), ...(signal ? [signal] : [])])); // 5 min + 8 times the audio's length
      if (res.status < 200 || res.status > 299) throw new SttError('whisper_failed', `whisper-server answered ${res.status}`, res.status >= 500);
      return parseServerJson(JSON.parse(res.text), offsetMs);
    } catch (e) {
      if (signal?.aborted) {
        // Our own server would go on working on a request nobody waits for: end it (the next call starts it again).
        // It ends the server's other requests too; those start it again and are sent once more (below). Not a server
        // one of them has already started again.
        if (!serverIsRemote() && proc === mine) stopServer();
        throw new SttError('timeout', 'The transcription was stopped.', true);
      }
      if (e instanceof SttError) throw e;
      if (attempt >= 1) throw new SttError('whisper_server_failed', `whisper-server: ${(e as Error).message}`, true);
      // connection refused / reset: the process died; ensureServer() starts it again on the next loop. `proc` is
      // cleared by its exit, not here: another request may already have started the next server.
    }
  }
}
