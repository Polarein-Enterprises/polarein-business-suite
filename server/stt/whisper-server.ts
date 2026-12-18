// Keeps the Whisper model loaded: whisper.cpp's bundled `whisper-server` (MIT) runs as one long-lived local process.
// Whoever needs it first starts it (the collab/worker process in production); anyone else on the machine finds it on
// the same port, so there is one instance per machine. If it dies the next call starts it again. WHISPER_SERVER_URL
// points at a server on another machine instead (then nothing is started here).
// WHISPER_ENGINE=faster-whisper: the program is docker/stt-faster-whisper/server.py (same HTTP API, same arguments) and
// WHISPER_MODEL is its model folder. A server started here stops WHISPER_IDLE_MS (2 min) after its last request, so
// nothing speech-related runs between meetings.
// Env: WHISPER_SERVER_BIN (default: whisper-server next to WHISPER_BIN / on PATH), WHISPER_SERVER_PORT (8178),
// WHISPER_SERVER_URL, WHISPER_THREADS (4), WHISPER_AUDIO_CTX (640 = windows up to ~12 s; 1500 = full 30 s, slower).
import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { SttError, normLang, type Language, type SttSegment } from './types';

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

export const buildServerArgs = (o: { model: string; port: number; threads?: number; audioCtx?: number }) => [
  '-m', o.model, '--host', '127.0.0.1', '--port', String(o.port), '-t', String(o.threads ?? 4), '-l', 'auto', '-ac', String(o.audioCtx ?? 640), '-sns', '-nth', '0.6',
];

let proc: ChildProcess | null = null;
let starting: Promise<void> | null = null;
export const serverStats = { starts: 0, lastStartMs: 0, lastError: '' };

async function alive(url = serverUrl()): Promise<boolean> {
  try {
    return (await fetch(`${url}/`, { signal: AbortSignal.timeout(2000) })).status < 500;
  } catch {
    return false;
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
    const t0 = Date.now();
    const port = Number(env.WHISPER_SERVER_PORT || 8178);
    const p = spawn(bin, buildServerArgs({ model: env.WHISPER_MODEL, port, threads: Number(env.WHISPER_THREADS) || 4, audioCtx: Number(env.WHISPER_AUDIO_CTX) || 640 }), { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr?.on('data', (d) => (err = (err + d).slice(-600)));
    let exited = false;
    p.on('exit', () => {
      exited = true;
      if (proc === p) proc = null;
    });
    proc = p;
    // Port taken by someone else's instance: they won the race; use theirs. Otherwise wait for the model to load.
    for (let i = 0; i < 240; i++) {
      await new Promise((r) => setTimeout(r, 250));
      if (await alive(serverUrl(env))) {
        serverStats.starts++;
        serverStats.lastStartMs = Date.now() - t0;
        return;
      }
      if (exited) break;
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
const LANG_ARG: Record<Language, string> = { en: 'en', hi: 'hi', hinglish: 'auto' };
const NOISE = /^[\[(][^\])]*[\])]$/; // [BLANK_AUDIO], (music)

/** whisper-server verbose_json -> segments (seconds -> ms, shifted by offsetMs). */
export function parseServerJson(json: any, offsetMs = 0): SttSegment[] {
  const raw = String(json?.language ?? '').toLowerCase();
  const language = LANG_CODE[raw] ?? normLang(raw);
  const out: SttSegment[] = [];
  const segs: any[] = Array.isArray(json?.segments) && json.segments.length ? json.segments : json?.text ? [{ text: json.text, start: 0, end: json.duration ?? 0 }] : [];
  for (const s of segs) {
    const text = String(s.text ?? '').trim();
    if (!text || NOISE.test(text)) continue;
    // A piece Whisper started without a leading space continues the previous line (it split inside a word).
    const prev = out.at(-1);
    if (prev && !/^\s/.test(String(s.text))) {
      prev.text += text;
      prev.endMs = offsetMs + Math.round(Number(s.end ?? 0) * 1000);
      continue;
    }
    out.push({ startMs: offsetMs + Math.round(Number(s.start ?? 0) * 1000), endMs: offsetMs + Math.round(Number(s.end ?? 0) * 1000), text, language });
  }
  return out;
}

/** One 16 kHz mono WAV through the loaded model. Retries once if the server went away. */
export async function serverTranscribe(wav: Buffer, language: Language, offsetMs = 0): Promise<SttSegment[]> {
  used(1);
  try {
    return await send(wav, language, offsetMs);
  } finally {
    used(-1);
  }
}

async function send(wav: Buffer, language: Language, offsetMs: number): Promise<SttSegment[]> {
  for (let attempt = 0; ; attempt++) {
    await ensureServer();
    try {
      const form = new FormData();
      form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'a.wav');
      form.set('response_format', 'verbose_json');
      form.set('temperature', '0.0');
      form.set('language', LANG_ARG[language]);
      const res = await fetch(`${serverUrl()}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(180_000 + Math.round(wav.length / 16)) }); // 3 min + twice the audio's length
      if (!res.ok) throw new SttError('whisper_failed', `whisper-server answered ${res.status}`, res.status >= 500);
      return parseServerJson(await res.json(), offsetMs);
    } catch (e) {
      if (e instanceof SttError) throw e;
      if (attempt >= 1) throw new SttError('whisper_server_failed', `whisper-server: ${(e as Error).message}`, true);
      // connection refused / reset: the process died; ensureServer() starts it again on the next loop
      if (!serverIsRemote()) proc = null;
    }
  }
}
