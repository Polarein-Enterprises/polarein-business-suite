// 7.9 N9-N11: a file transcription knows when its work began, can be cancelled, is forgotten once read, and a Groq
// failure hands whisper.cpp pieces it can hear. A fake engine on this machine; needs ffmpeg.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { groqTranscribe } from './groq';
import { createWhisper, fileLimitMs, transcribeChunk } from './whisper';

const until = async (ok: () => Promise<boolean> | boolean) => {
  for (const end = Date.now() + 10_000; !(await ok()); ) {
    assert.ok(Date.now() < end, 'timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('a job: queued until its work starts, cancellable, gone once read', async () => {
  const held: ServerResponse[] = [];
  let dropped = 0;
  const engine = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method !== 'POST') return void res.writeHead(200).end('ok');
      res.on('close', () => res.writableEnded || dropped++);
      held.push(res);
    });
  });
  await new Promise<void>((r) => engine.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { WHISPER_ENGINE: 'faster-whisper', WHISPER_SERVER_URL: `http://127.0.0.1:${(engine.address() as AddressInfo).port}` });
  delete process.env.GROQ_API_KEY;
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-jobs-'));
  const file = path.join(dir, 'a.wav');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=2', file]);
  try {
    const p = createWhisper();
    const ask = () => p.transcribeFile({ filePath: file, language: 'en', diarize: false });
    const first = await ask();
    await until(() => held.length === 1);
    const second = await ask();
    const one = await p.getFileResult(first.jobId);
    const two = await p.getFileResult(second.jobId);
    assert.ok(one.state === 'pending' && !one.queued && one.startedAt! > 0 && one.durationMs! >= 1900);
    assert.ok(two.state === 'pending' && two.queued, 'the second waits for the engine');

    p.cancel!(first.jobId);
    await until(() => dropped === 1); // the request is cut off, not left running
    await until(() => held.length === 2); // and the next one starts
    held[1].writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ language: 'en', segments: [{ start: 0, end: 1, text: ' Hello', avg_logprob: -0.1 }] }));
    let done = await p.getFileResult(second.jobId);
    await until(async () => (done.state === 'pending' ? ((done = await p.getFileResult(second.jobId)), false) : true));
    assert.equal(done.state, 'done');
    const again = await p.getFileResult(second.jobId);
    assert.ok(again.state === 'failed' && again.error.code === 'job_lost', 'a result that was read is not kept');
    assert.equal(held.length, 2);
  } finally {
    engine.closeAllConnections();
    engine.close();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.WHISPER_SERVER_URL;
    delete process.env.WHISPER_ENGINE;
  }
});

test("the limit grows with the audio's length", () => {
  assert.equal(fileLimitMs(60_000), 30 * 60_000);
  assert.equal(fileLimitMs(6 * 3600_000), 24 * 3600_000);
});

test('Groq fails with whisper.cpp as the engine: it gets pieces that fit its window', async () => {
  const pcm = Buffer.alloc(40_000 * 32);
  const got: [number, number][] = [];
  await transcribeChunk(pcm, 'en', 5000, [], {}, {
    groq: async () => null,
    own: async (slice, _l, offset) => (got.push([offset!, slice.length / 32]), []),
  });
  assert.ok(got.length > 1 && got.every(([, ms]) => ms <= 12_000), JSON.stringify(got));
  assert.equal(got[0][0], 5000);
});

test('a Groq request in flight is aborted with its job', async () => {
  let dropped = 0;
  const server = createServer((req, res) => (req.resume(), void res.on('close', () => res.writableEnded || dropped++)));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = new URL(`http://zz.test:${(server.address() as AddressInfo).port}/x`);
  const abort = new AbortController();
  try {
    const asked = groqTranscribe(Buffer.alloc(100), 'en', [], 0, { GROQ_API_KEY: 'zz-fake' } as unknown as NodeJS.ProcessEnv, { resolve: async () => ['127.0.0.1'], isPublic: () => true, checkUrl: () => ({ ok: true, url, hostname: 'zz.test' }), transport: 'http' }, abort.signal);
    setTimeout(() => abort.abort(), 200);
    const t0 = Date.now();
    assert.equal(await asked, null);
    assert.ok(Date.now() - t0 < 5000);
    await until(() => dropped === 1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('Groq only where it beats the server: Hinglish stays on the installed Hinglish model', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-groq-'));
  const sent: string[] = [];
  const run = { groq: async (_w: Buffer, l: string) => (sent.push(l), []), own: async () => [] };
  Object.assign(process.env, { WHISPER_ENGINE: 'faster-whisper', WHISPER_MODEL: path.join(dir, 'large-v3-turbo') });
  try {
    const pcm = Buffer.alloc(32_000);
    await transcribeChunk(pcm, 'hinglish', 0, [], {}, run);
    mkdirSync(path.join(dir, 'hinglish'));
    writeFileSync(path.join(dir, 'hinglish', 'model.bin'), 'x');
    writeFileSync(path.join(dir, 'hinglish', 'pbs-model.json'), '{"name":"ZZ","language":"en"}');
    await transcribeChunk(pcm, 'hinglish', 0, [], {}, run);
    await transcribeChunk(pcm, 'en', 0, [], {}, run);
    assert.deepEqual(sent, ['hinglish', 'en']);
  } finally {
    delete process.env.WHISPER_ENGINE;
    delete process.env.WHISPER_MODEL;
    rmSync(dir, { recursive: true, force: true });
  }
});
