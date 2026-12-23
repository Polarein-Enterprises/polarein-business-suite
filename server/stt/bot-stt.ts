/*
 * 7.3 MT-23: the speech door for Polarein Notetaker. The bot service (Vexa) sends each window of call audio to an
 * OpenAI-style endpoint, POST /v1/audio/transcriptions (multipart: file, language, ...). This answers it with PBS's own
 * Whisper (whisper-server.ts), so the notetaker's words come from the same engine as everything else.
 * Off unless NOTETAKER_STT_TOKEN is set (the bot service sends it as "Authorization: Bearer ..."). Listens on
 * NOTETAKER_STT_HOST (default 0.0.0.0, because the bot runs in a container) : NOTETAKER_STT_PORT (default 8179).
 * Without a live transcript nothing is transcribed here: the bot only needs an answer to keep track of who speaks when, so
 * every window gets a placeholder (a different one each time, or the bot takes it for a repeat).
 * Never logs audio or text.
 */
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { cappedForm, isTooLarge } from '../../src/lib/capped-body';
import { liveTranscriptOn } from '../../src/lib/meetings/capture-rules';
import type { Language } from './types';
import { serverTranscribe } from './whisper-server';

const MAX_BYTES = 25 * 1024 * 1024;

/** About 52 minutes of 16 kHz mono; the bot sends windows of seconds. A tiny file of silence must not unpack without end. */
const MAX_WAV_BYTES = 100 * 1024 * 1024;
const FFMPEG_MS = 60_000;

/** Any audio the bot sends (FLAC by default) as a 16 kHz mono WAV, which is what whisper-server reads. */
export function toWav(audio: Buffer, { maxBytes = MAX_WAV_BYTES, timeoutMs = FFMPEG_MS } = {}): Promise<Buffer> {
  if (audio.subarray(0, 4).toString() === 'RIFF') return Promise.resolve(audio); // the bot's own WAV is 16 kHz mono already
  return new Promise((resolve, reject) => {
    const p = spawn(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ar', '16000', '-ac', '1', '-f', 'wav', 'pipe:1'], { timeout: 120_000, killSignal: 'SIGKILL' });
    let out: Buffer[] = [];
    let size = 0;
    const stop = (why: string) => {
      out = [];
      clearTimeout(timer);
      p.kill('SIGKILL');
      reject(new Error(why));
    };
    const timer = setTimeout(() => stop('ffmpeg took too long'), timeoutMs);
    p.stdout.on('data', (d: Buffer) => {
      size += d.length;
      if (size > maxBytes) return stop('the decoded audio is too large');
      out.push(d);
    });
    p.on('error', (e) => stop(e.message));
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`ffmpeg exited ${code}`));
    });
    p.stdin.on('error', () => undefined);
    p.stdin.end(audio);
  });
}

export const langOf = (v: unknown): Language => (v === 'en' || v === 'hi' ? v : 'hinglish'); // "auto", missing or anything else: Whisper detects

const bearerOk = (req: IncomingMessage, token: string) => {
  const got = Buffer.from((req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
};

let heard = 0;

export async function handle(req: IncomingMessage, token: string): Promise<{ status: number; body: unknown }> {
  if (!bearerOk(req, token)) return { status: 401, body: { error: 'unauthorized' } };
  const url = new URL(req.url ?? '/', 'http://x');
  if (req.method === 'GET' && url.pathname === '/v1/models') return { status: 200, body: { data: [{ id: 'whisper-1', object: 'model' }] } };
  if (req.method !== 'POST' || url.pathname !== '/v1/audio/transcriptions') return { status: 404, body: { error: 'not found' } };
  if (Number(req.headers['content-length'] ?? 0) > MAX_BYTES) return { status: 413, body: { error: 'too large' } };
  try {
    // Capped while it streams: Content-Length above is only a courtesy check, a chunked request has none.
    const form = await cappedForm(new Request('http://x/', { method: 'POST', headers: { 'content-type': String(req.headers['content-type'] ?? '') }, body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } as RequestInit), MAX_BYTES + 1024 * 1024);
    const file = form.get('file');
    if (!(file instanceof Blob)) return { status: 400, body: { error: 'file is required' } };
    if (!liveTranscriptOn()) return { status: 200, body: { text: `voice ${++heard}`, language: null, duration: 0, segments: [] } };
    const wav = await toWav(Buffer.from(await file.arrayBuffer()));
    const segs = await serverTranscribe(wav, langOf(form.get('language')));
    return {
      status: 200,
      body: {
        text: segs.map((s) => s.text).join(' '),
        language: segs[0]?.language ?? null,
        duration: (wav.length - 44) / 32000,
        segments: segs.map((s, i) => ({ id: i, start: s.startMs / 1000, end: s.endMs / 1000, text: s.text })),
      },
    };
  } catch (e) {
    if (isTooLarge(e)) return { status: 413, body: { error: 'too large' } };
    return { status: 500, body: { error: `speech failed: ${(e as Error).message.slice(0, 120)}` } };
  }
}

export function startBotStt(env = process.env) {
  const token = env.NOTETAKER_STT_TOKEN;
  if (!token) return null;
  const server = createServer((req, res) => void handle(req, token).then((r) => res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body))));
  const port = Number(env.NOTETAKER_STT_PORT || 8179);
  server.listen(port, env.NOTETAKER_STT_HOST || '0.0.0.0', () => console.log(`notetaker speech door on :${port}/v1/audio/transcriptions`));
  return server;
}
