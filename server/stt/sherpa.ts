// Client for sherpa-worker.cjs: one long-lived child process per Node process, started on first use and restarted
// on the next call after a crash. It carries Silero VAD (live and upload segmentation) and 3D-Speaker embeddings.
// Env: SHERPA_VAD_MODEL, SHERPA_EMBEDDING_MODEL (paths to the .onnx files; scripts/setup-transcription.sh prints them).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { SttError } from './types';

const readable = (p?: string) => {
  try {
    accessSync(p!, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};
export const vadAvailable = (env = process.env) => readable(env.SHERPA_VAD_MODEL);
export const embeddingAvailable = (env = process.env) => readable(env.SHERPA_EMBEDDING_MODEL);

export type VadSegment = { startSample: number; pcm: Buffer; emb: number[] | null };
export type VadHandlers = { onSegment(s: VadSegment): void; onSpeech(speaking: boolean, atSample: number): void; onDied(): void };

let child: ChildProcessWithoutNullStreams | null = null;
let nextId = 1;
const pending = new Map<number, { resolve(m: any): void; reject(e: Error): void }>();
const sessions = new Map<string, VadHandlers>();

function start(): ChildProcessWithoutNullStreams {
  if (child) return child;
  const script = process.env.PBS_SHERPA_WORKER ?? path.join(process.cwd(), 'server/stt/sherpa-worker.cjs');
  const c = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  c.stderr.pipe(process.stderr);
  child = c;
  createInterface({ input: c.stdout }).on('line', (line) => {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.ev === 'seg') sessions.get(m.sid)?.onSegment({ startSample: m.startSample, pcm: Buffer.from(m.pcm, 'base64'), emb: m.emb });
    else if (m.ev === 'speech') sessions.get(m.sid)?.onSpeech(m.speaking, m.atSample);
    else if (m.id !== undefined) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (p) (m.ok ? p.resolve(m) : p.reject(new SttError('sherpa_failed', `Speaker/VAD helper: ${m.error}`, false)));
    }
  });
  c.stdin.on('error', () => undefined);
  c.on('exit', () => {
    if (child === c) child = null;
    for (const [, p] of pending) p.reject(new SttError('sherpa_failed', 'The speaker/VAD helper stopped.', true));
    pending.clear();
    for (const h of sessions.values()) h.onDied();
    sessions.clear();
  });
  return c;
}

function request(msg: Record<string, unknown>, timeoutMs = 120_000): Promise<any> {
  const id = nextId++;
  const c = start();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => (pending.delete(id), reject(new SttError('timeout', 'The speaker/VAD helper did not answer.', true))), timeoutMs);
    pending.set(id, { resolve: (m) => (clearTimeout(t), resolve(m)), reject: (e) => (clearTimeout(t), reject(e)) });
    c.stdin.write(JSON.stringify({ ...msg, id }) + '\n');
  });
}

/** Opens a VAD stream. `embed`: also compute a speaker embedding for each segment (>= 1 s). */
export async function openVad(sid: string, h: VadHandlers, o: { embed: boolean; maxSpeechSec?: number }) {
  if (!vadAvailable()) throw new SttError('not_configured', 'The voice-activity model is missing (SHERPA_VAD_MODEL).', false);
  sessions.set(sid, h);
  try {
    await request({ op: 'vad_open', sid, embed: o.embed && embeddingAvailable(), maxSpeechSec: o.maxSpeechSec ?? 8 }, 30_000);
  } catch (e) {
    sessions.delete(sid);
    throw e;
  }
  return {
    feed(pcm: Uint8Array) {
      child?.stdin.write(JSON.stringify({ op: 'vad_feed', sid, pcm: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64') }) + '\n');
    },
    /** Ends the speech in progress and emits it; resolves when the helper has handed over every segment. */
    flush: () => request({ op: 'vad_flush', sid }, 30_000).then(() => undefined),
    close() {
      sessions.delete(sid);
      if (child) child.stdin.write(JSON.stringify({ op: 'vad_close', sid, id: nextId++ }) + '\n');
    },
  };
}

/** One embedding for a PCM clip (>= 1 s), or null. */
export async function embedPcm(pcm: Uint8Array): Promise<number[] | null> {
  if (!embeddingAvailable()) throw new SttError('not_configured', 'The speaker model is missing (SHERPA_EMBEDDING_MODEL).', false);
  return (await request({ op: 'embed', pcm: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64') })).emb;
}

/** Embeddings of up to six 20 s windows of a 16 kHz mono WAV (enrolment averages them). */
export async function embedFile(wav: string): Promise<number[][]> {
  if (!embeddingAvailable()) throw new SttError('not_configured', 'The speaker model is missing (SHERPA_EMBEDDING_MODEL).', false);
  return (await request({ op: 'embed_file', path: wav })).embs;
}

export async function sherpaHealth(): Promise<{ sherpa: string; vad: boolean; embedding: boolean; dim: number }> {
  return request({ op: 'health' }, 30_000);
}

/** Stops the helper (tests, shutdown). */
export function stopSherpa() {
  child?.kill();
}
