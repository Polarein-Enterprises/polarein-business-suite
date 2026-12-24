// 7.9 N9-N11: a file transcription knows when its work began, can be cancelled, is forgotten once read, and a Groq
// failure hands whisper.cpp pieces it can hear. A fake engine on this machine; needs ffmpeg.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { groqTranscribe } from './groq';
import { busy, createWhisper, fileLimitMs, transcribeChunk, transcribeLong, transcribePcm } from './whisper';
import { SttError } from './types';
import { serverTranscribe } from './whisper-server';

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

test("a decode longer than fetch's own 5-minute header timeout still comes back", async () => {
  const srv = createServer((req, res) => {
    req.resume();
    req.on('end', () => setTimeout(() => res.end(JSON.stringify({ language: 'en', segments: [{ start: 0, end: 1, text: ' slow but done' }] })), req.method === 'POST' ? 2500 : 0));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const g = globalThis as unknown as Record<symbol, any>;
  const key = Symbol.for('undici.globalDispatcher.1');
  process.env.WHISPER_SERVER_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  await (await fetch(process.env.WHISPER_SERVER_URL)).text();
  const was = g[key];
  g[key] = new was.constructor({ headersTimeout: 100 }); // fetch's default is 300 s: the same limit, sooner
  try {
    assert.deepEqual((await serverTranscribe(Buffer.alloc(32_000), 'en')).map((s) => s.text), ['slow but done']);
  } finally {
    g[key] = was;
    delete process.env.WHISPER_SERVER_URL;
    srv.close();
  }
});

test('one failed chunk is tried again alone, and finished chunks are kept for the next try', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-parts-'));
  const pcm = Buffer.alloc(60 * 32_000); // three chunks of at most 25 s
  const ran: number[] = [];
  let failures = 1;
  const run = async (_p: Buffer, _l: string, offsetMs: number) => {
    ran.push(offsetMs);
    if (offsetMs > 0 && offsetMs < 30_000 && failures-- > 0) throw new SttError('whisper_failed', 'busy', true);
    return [{ startMs: offsetMs + 5000, endMs: offsetMs + 6000, text: `at ${offsetMs}`, language: 'en' }];
  };
  try {
    const keep = { file: path.join(dir, 'parts.json'), progress: [] as string[] };
    const onProgress = (p: string) => keep.progress.push(p);
    await transcribeLong(pcm, 'en', [], run, 25_000, { file: keep.file, onProgress });
    assert.equal(ran.length, 4, 'only the failed chunk ran twice');
    assert.deepEqual(keep.progress, ['1/3', '2/3', '3/3']);

    ran.length = 0;
    rmSync(keep.file);
    failures = 9;
    await assert.rejects(transcribeLong(pcm, 'en', [], run, 25_000, { file: keep.file }), /busy/);
    failures = 0;
    const first = ran[0];
    ran.length = 0;
    const lines = await transcribeLong(pcm, 'en', [], run, 25_000, { file: keep.file });
    assert.ok(!ran.includes(first), 'the finished first chunk is not decoded again');
    assert.equal(ran.length, 2);
    assert.equal(lines[0].text, 'at 0');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("speaker separation gets its own time: the channel's clock starts again when it begins", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-clock-'));
  const cli = path.join(dir, 'cli.cjs');
  writeFileSync(cli, 'setTimeout(() => console.log("[]"), 1500)');
  const srv = createServer((req, res) => {
    req.resume();
    req.on('end', () => setTimeout(() => res.end(JSON.stringify({ language: 'en', segments: [{ start: 0, end: 1, text: ' hello' }] })), req.method === 'POST' ? 600 : 0));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const file = path.join(dir, 'a.wav');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=2', '-ar', '16000', '-ac', '1', file]);
  Object.assign(process.env, { WHISPER_ENGINE: 'faster-whisper', WHISPER_SERVER_URL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, PBS_DIARIZE_CLI: cli, SHERPA_SEGMENTATION_MODEL: cli, SHERPA_EMBEDDING_MODEL: cli });
  try {
    const p = createWhisper();
    const { jobId } = await p.transcribeFile({ filePath: file, language: 'en', diarize: true });
    const clocks: number[] = [];
    await until(async () => {
      const r = await p.getFileResult(jobId);
      if (r.state === 'pending' && r.startedAt && r.startedAt !== clocks.at(-1)) clocks.push(r.startedAt);
      return r.state !== 'pending';
    });
    assert.equal(clocks.length, 2);
    assert.ok(clocks[1] - clocks[0] >= 500);
  } finally {
    for (const k of ['WHISPER_ENGINE', 'WHISPER_SERVER_URL', 'PBS_DIARIZE_CLI', 'SHERPA_SEGMENTATION_MODEL', 'SHERPA_EMBEDDING_MODEL']) delete process.env[k];
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a 73 s line from the engine (Apex) becomes short lines from its word times, with or without speaker separation', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-long-line-'));
  // no punctuation and no pause anywhere: only the word times can cut it
  const words = Array.from({ length: 146 }, (_, i) => ({ word: ` w${i}`, start: i / 2, end: i / 2 + 0.45, probability: 0.9 }));
  const srv = createServer((req, res) => {
    req.resume();
    req.on('end', () => res.end(JSON.stringify({ language: 'hi', segments: [{ start: 0, end: 73, text: words.map((w) => w.word).join(''), words }] })));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const file = path.join(dir, 'a.wav');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=73', '-ar', '16000', '-ac', '1', file]);
  Object.assign(process.env, { WHISPER_ENGINE: 'faster-whisper', WHISPER_SERVER_URL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}` });
  try {
    const p = createWhisper();
    const { jobId } = await p.transcribeFile({ filePath: file, language: 'hinglish', diarize: false });
    let r = await p.getFileResult(jobId);
    await until(async () => (r = await p.getFileResult(jobId)).state !== 'pending');
    assert.equal(r.state, 'done');
    const lines = r.state === 'done' ? r.segments : [];
    assert.ok(lines.length >= 3, `${lines.length} lines`);
    assert.ok(lines.every((l) => l.endMs - l.startMs <= 30_000));
    assert.equal(lines.map((l) => l.text).join(' '), words.map((w) => w.word.trim()).join(' '));
    assert.equal(lines[1].startMs, lines[1].words![0].startMs);
  } finally {
    delete process.env.WHISPER_ENGINE;
    delete process.env.WHISPER_SERVER_URL;
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Several chunks of one recording at once (faster-whisper on this machine). A fake engine that answers when told to.
test('chunks in a pool: never more than n at once, joined in the order of the recording', async () => {
  const pcm = Buffer.alloc(148 * 32_000); // six chunks of at most 25 s
  let now = 0;
  let most = 0;
  const started: number[] = [];
  const progress: string[] = [];
  const run = async (_p: Buffer, _l: string, offsetMs: number) => {
    most = Math.max(most, ++now);
    started.push(offsetMs);
    await new Promise((r) => setTimeout(r, offsetMs === 0 ? 120 : 20)); // the first chunk is the last of its round to finish
    now--;
    return [{ startMs: offsetMs + 5000, endMs: offsetMs + 6000, text: `at ${offsetMs}`, language: 'en' }];
  };
  const lines = await transcribeLong(pcm, 'en', [], run, 25_000, { onProgress: (p) => progress.push(p) }, 3);
  assert.equal(most, 3);
  assert.equal(started.length, 6);
  assert.deepEqual(lines.map((l) => l.startMs), [...lines.map((l) => l.startMs)].sort((a, b) => a - b));
  assert.equal(lines[0].text, 'at 0');
  assert.equal(lines.length, 6);
  assert.deepEqual(progress, ['1/6', '2/6', '3/6', '4/6', '5/6', '6/6']);

  // one at a time gives the same lines
  now = most = 0;
  assert.deepEqual(await transcribeLong(pcm, 'en', [], run, 25_000, {}, 1), lines);
  assert.equal(most, 1);
});

test('a chunk fails in the pool: no new chunk is taken, the finished ones are saved, the next try decodes the rest', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-pool-'));
  const file = path.join(dir, 'parts.json');
  const pcm = Buffer.alloc(148 * 32_000);
  const ran: number[] = [];
  let broken = true;
  const run = async (_p: Buffer, _l: string, offsetMs: number) => {
    ran.push(offsetMs);
    const second = offsetMs > 0 && offsetMs < 30_000;
    await new Promise((r) => setTimeout(r, second ? 10 : 80)); // it fails while its neighbours are still decoding
    if (second && broken) throw new SttError('whisper_failed', 'broken', false);
    return [{ startMs: offsetMs + 5000, endMs: offsetMs + 6000, text: `at ${offsetMs}`, language: 'en' }];
  };
  try {
    await assert.rejects(transcribeLong(pcm, 'en', [], run, 25_000, { file }, 3), /broken/);
    assert.equal(ran.length, 3, 'the three under way, and no more');
    assert.equal(Object.keys(JSON.parse(readFileSync(file, 'utf8'))).length, 2, 'both that finished after the failure are kept');
    const first = [...ran];
    ran.length = 0;
    broken = false;
    const lines = await transcribeLong(pcm, 'en', [], run, 25_000, { file }, 3);
    assert.equal(ran.length, 4);
    assert.ok(!ran.includes(first[0]) && !ran.includes(first[2]) && ran.includes(first[1]));
    assert.deepEqual(lines.map((l) => l.text), [first[0], first[2], ...ran].sort((a, b) => a - b).map((o) => `at ${o}`));
    assert.equal(Object.keys(JSON.parse(readFileSync(file, 'utf8'))).length, 6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the engine queue lets WHISPER_PARALLEL requests through at once, and no more', async () => {
  let now = 0;
  let most = 0;
  const srv = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method !== 'POST') return void res.end('ok');
      most = Math.max(most, ++now);
      setTimeout(() => (now--, res.end(JSON.stringify({ language: 'en', segments: [{ start: 0, end: 1, text: ' hello there' }] }))), 150);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { WHISPER_ENGINE: 'faster-whisper', WHISPER_SERVER_URL: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, WHISPER_PARALLEL: '2' });
  try {
    const asked = [0, 1, 2, 3, 4].map((i) => transcribePcm(Buffer.alloc(32_000), 'en', i * 1000));
    assert.equal(busy(), 5);
    assert.deepEqual((await Promise.all(asked)).map((s) => s[0].startMs), [0, 1000, 2000, 3000, 4000]);
    assert.equal(most, 2);
    assert.equal(busy(), 0);
  } finally {
    for (const k of ['WHISPER_ENGINE', 'WHISPER_SERVER_URL', 'WHISPER_PARALLEL']) delete process.env[k];
    srv.close();
  }
});
