// Shared contract suite: the same checks over every adapter, fed recorded-shape fixtures. No network, no keys.
// Run: pnpm tsx --test server/stt/contract.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeepgram, parseDeepgramBatch, parseDeepgramLive } from './deepgram';
import { createSarvam, parseSarvamBatch } from './sarvam';
import { getSpeechProvider, configuredProviders } from './index';
import { SttError, type SpeechProvider, type SttSegment, type FileResult } from './types';
import type { AdapterOptions, FetchLike, Sock } from './transport';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const audioFile = join(mkdtempSync(join(tmpdir(), 'stt-')), 'standup.wav');
writeFileSync(audioFile, Buffer.alloc(3200));

class FakeSock extends EventEmitter implements Sock {
  sent: (string | Uint8Array)[] = [];
  onSend: (d: string | Uint8Array) => void = () => {};
  send(d: string | Uint8Array) {
    this.sent.push(d);
    this.onSend(d);
  }
  close(code = 1000) {
    setImmediate(() => this.emit('close', code));
  }
  push(msg: unknown) {
    this.emit('message', Buffer.from(JSON.stringify(msg)), false);
  }
}
function sockFactory(opts: { fail?: string } = {}) {
  const made: { sock?: FakeSock; url?: string; headers?: Record<string, string> } = {};
  const factory = (url: string, headers: Record<string, string>) => {
    const s = new FakeSock();
    Object.assign(made, { sock: s, url, headers });
    setImmediate(() => (opts.fail ? s.emit('error', new Error(opts.fail)) : s.emit('open')));
    return s;
  };
  return { factory, made };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Case {
  name: string;
  make(o: AdapterOptions): SpeechProvider;
  liveFixture: any[];
  endMessage: object;
  audioForwarded(sent: string | Uint8Array, pcm: Uint8Array): boolean;
  batchFetch: FetchLike;
  batchDiarized: boolean;
}

const SARVAM_API = 'https://api.sarvam.ai/speech-to-text/job/v1';
const cases: Case[] = [
  {
    name: 'deepgram',
    make: (o) => createDeepgram({ apiKey: 'test-key', ...o }),
    liveFixture: fx('deepgram-live'),
    endMessage: { type: 'CloseStream' },
    audioForwarded: (sent, pcm) => sent instanceof Uint8Array && Buffer.from(sent).equals(Buffer.from(pcm)),
    batchFetch: (async (url: string, init: RequestInit) => {
      assert.match(url, /^https:\/\/api\.deepgram\.com\/v1\/listen\?.*utterances=true/);
      assert.equal(init.method, 'POST');
      assert.equal((init.headers as any).Authorization, 'Token test-key');
      return json(fx('deepgram-batch'));
    }) as FetchLike,
    batchDiarized: true,
  },
  {
    name: 'sarvam',
    make: (o) => createSarvam({ apiKey: 'test-key', ...o }),
    liveFixture: fx('sarvam-live'),
    endMessage: { event: 'end' },
    audioForwarded: (sent, pcm) => typeof sent === 'string' && JSON.parse(sent).event === 'audio_input' && Buffer.from(JSON.parse(sent).audio, 'base64').equals(Buffer.from(pcm)),
    batchFetch: (async (url: string, init: RequestInit = {}) => {
      const h = (init.headers ?? {}) as Record<string, string>;
      if (url.startsWith('https://blob.test/')) {
        if (init.method === 'PUT') return assert.equal(h['x-ms-blob-type'], 'BlockBlob'), new Response(null, { status: 201 });
        return json(fx('sarvam-batch'));
      }
      assert.equal(h['api-subscription-key'], 'test-key');
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      if (url === SARVAM_API) return assert.equal(body.job_parameters.model, 'saaras:v4'), json({ job_id: 'job_1', job_state: 'Accepted', storage_container_type: 'Azure_V1' }, 202);
      if (url === `${SARVAM_API}/upload-files`) return json({ job_id: 'job_1', upload_urls: { 'standup.wav': { file_url: 'https://blob.test/up' } }, storage_container_type: 'Azure_V1' });
      if (url === `${SARVAM_API}/job_1/start`) return json({ job_id: 'job_1', job_state: 'Running' });
      if (url === `${SARVAM_API}/job_1/status`)
        return json({ job_id: 'job_1', job_state: 'Completed', job_details: [{ inputs: [], outputs: [{ file_name: '0.json' }], state: 'Success' }] });
      if (url === `${SARVAM_API}/download-files`) return json({ job_id: 'job_1', download_urls: { '0.json': { file_url: 'https://blob.test/0.json' } } });
      throw new Error(`unexpected ${url}`);
    }) as FetchLike,
    batchDiarized: true,
  },
];

function checkSegments(segs: SttSegment[], diarized: boolean) {
  assert.ok(segs.length > 0, 'has segments');
  for (const s of segs) {
    assert.ok(Number.isInteger(s.startMs) && Number.isInteger(s.endMs), 'integer ms');
    assert.ok(s.startMs >= 0 && s.startMs <= s.endMs, 'startMs <= endMs');
    assert.ok(s.endMs < 24 * 3600 * 1000 && s.endMs >= 100, 'looks like ms, not seconds');
    assert.ok(s.text.length > 0 && s.text === s.text.trim(), 'non-empty trimmed text');
    if (diarized) assert.match(s.speaker ?? '', /^speaker_[1-9]\d*$/);
    if (s.language !== undefined) assert.ok(['en', 'hi'].includes(s.language), `language ${s.language}`);
    if (s.confidence !== undefined) assert.ok(s.confidence >= 0 && s.confidence <= 1);
  }
}

async function poll(p: SpeechProvider, jobId: string): Promise<FileResult> {
  for (let i = 0; i < 50; i++) {
    const r = await p.getFileResult(jobId);
    if (r.state !== 'pending') return r;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('still pending');
}
async function batchError(p: SpeechProvider): Promise<SttError> {
  try {
    const { jobId } = await p.transcribeFile({ filePath: audioFile, language: 'hinglish', diarize: true });
    const r = await poll(p, jobId);
    assert.equal(r.state, 'failed');
    return (r as { error: SttError }).error;
  } catch (e) {
    assert.ok(e instanceof SttError, 'throws SttError');
    return e;
  }
}

for (const c of cases) {
  test(`${c.name}: batch fixture -> valid diarized segments with Hinglish text`, async () => {
    const p = c.make({ fetch: c.batchFetch });
    const { jobId } = await p.transcribeFile({ filePath: audioFile, language: 'hinglish', diarize: true });
    const r = await poll(p, jobId);
    assert.equal(r.state, 'done');
    const segs = (r as { segments: SttSegment[] }).segments;
    checkSegments(segs, c.batchDiarized);
    assert.deepEqual([...new Set(segs.map((s) => s.speaker))].sort(), ['speaker_1', 'speaker_2']);
    assert.ok(segs.some((s) => /[ऀ-ॿ]/.test(s.text) && /[a-z]/i.test(s.text)), 'Devanagari + Latin in one segment');
  });

  test(`${c.name}: live session lifecycle with a fake socket`, async () => {
    const { factory, made } = sockFactory();
    const p = c.make({ socket: factory });
    const s = await p.openLiveSession({ language: 'hinglish', channel: 'mic', keywords: ['PBS'] });
    const sock = made.sock!;
    assert.ok(!JSON.stringify(made.url).includes('test-key'), 'key not in URL');
    assert.ok(Object.values(made.headers!).some((v) => v.includes('test-key')), 'key in a header');

    const partials: [string, number][] = [];
    const finals: SttSegment[] = [];
    let closeInfo: { clean: boolean } | undefined;
    const errors: SttError[] = [];
    s.onPartial((t, ms) => partials.push([t, ms]));
    s.onFinal((segs) => finals.push(...segs));
    s.onError((e) => errors.push(e));
    s.onClose((i) => (closeInfo = i));

    const pcm = new Uint8Array(3200).map((_, i) => i % 256); // 100 ms
    s.sendAudio(pcm);
    assert.ok(c.audioForwarded(sock.sent.at(-1)!, pcm), 'sendAudio forwards the frame');

    // Everything except the last message streams now; the last one is the reply to the end message.
    const last = c.liveFixture.at(-1);
    for (const m of c.liveFixture.slice(0, -1)) sock.push(m);
    let finalArrived = false;
    sock.onSend = (d) => {
      if (typeof d === 'string' && JSON.stringify(JSON.parse(d)) === JSON.stringify(c.endMessage)) {
        setImmediate(() => {
          sock.push(last);
          finalArrived = true;
          sock.close(1000);
        });
      }
    };
    await s.finish();
    assert.ok(finalArrived, 'finish() resolved after the final message');
    assert.deepEqual(closeInfo, { clean: true });
    assert.equal(errors.length, 0);
    assert.ok(partials.length >= 1 && partials.every(([t, ms]) => t === t.trim() && t && ms >= 0));
    checkSegments(finals, false);
    assert.ok(finals.some((f) => f.language === 'en'), 'language reported');
  });

  test(`${c.name}: HTTP errors map to SttError with retryable flag`, async () => {
    const status = (n: number) => (async () => json({ err_code: 'X', err_msg: 'nope', error: { message: 'nope', code: 'x' } }, n)) as unknown as FetchLike;
    const auth = await batchError(c.make({ fetch: status(401) }));
    assert.equal(auth.retryable, false);
    assert.equal(auth.code, 'auth');
    assert.equal((await batchError(c.make({ fetch: status(400) }))).retryable, false);
    assert.equal((await batchError(c.make({ fetch: status(429) }))).retryable, true);
    assert.equal((await batchError(c.make({ fetch: status(503) }))).retryable, true);
    const net = await batchError(c.make({ fetch: (async () => { throw new TypeError('fetch failed'); }) as unknown as FetchLike }));
    assert.equal(net.code, 'network');
    assert.equal(net.retryable, true);
  });

  test(`${c.name}: live handshake and drop errors`, async () => {
    await assert.rejects(c.make({ socket: sockFactory({ fail: 'Unexpected server response: 401' }).factory }).openLiveSession({ language: 'en', channel: 'tab' }), (e: SttError) => e.code === 'auth' && !e.retryable);
    await assert.rejects(c.make({ socket: sockFactory({ fail: 'Unexpected server response: 503' }).factory }).openLiveSession({ language: 'en', channel: 'tab' }), (e: SttError) => e.retryable);
    await assert.rejects(c.make({ socket: sockFactory({ fail: 'connect ECONNREFUSED' }).factory }).openLiveSession({ language: 'en', channel: 'tab' }), (e: SttError) => e.code === 'network' && e.retryable);

    const { factory, made } = sockFactory();
    const s = await c.make({ socket: factory }).openLiveSession({ language: 'hi', channel: 'mic' });
    const got: { err?: SttError; close?: { clean: boolean } } = {};
    s.onError((e) => (got.err = e));
    s.onClose((i) => (got.close = i));
    made.sock!.close(1011);
    await new Promise((r) => setImmediate(r));
    assert.equal(got.err?.retryable, true);
    assert.deepEqual(got.close, { clean: false });
  });

  test(`${c.name}: missing key -> not_configured`, async () => {
    const saved = { d: process.env.DEEPGRAM_API_KEY, s: process.env.SARVAM_API_KEY };
    delete process.env.DEEPGRAM_API_KEY;
    delete process.env.SARVAM_API_KEY;
    const p = c.name === 'deepgram' ? createDeepgram() : createSarvam();
    await assert.rejects(p.openLiveSession({ language: 'en', channel: 'mic' }), (e: SttError) => e.code === 'not_configured' && !e.retryable);
    Object.assign(process.env, saved.d ? { DEEPGRAM_API_KEY: saved.d } : {}, saved.s ? { SARVAM_API_KEY: saved.s } : {});
  });
}

test('parsers: units, speakers, languages', () => {
  const dgFinal = parseDeepgramLive(fx('deepgram-live')[3]).finals!;
  assert.deepEqual(dgFinal.map((s) => [s.speaker, s.startMs, s.endMs]), [['speaker_1', 80, 2100], ['speaker_2', 2600, 3900]]);
  assert.equal(dgFinal[0].text, 'Aman, कल तक banner भेज देना please.');
  assert.deepEqual(parseDeepgramLive(fx('deepgram-live')[1]).partial, { text: 'Aman कल तक', startMs: 0 });
  assert.deepEqual(parseDeepgramBatch(fx('deepgram-batch')).map((s) => s.language), ['en', 'hi', 'en']);
  assert.deepEqual(parseSarvamBatch(fx('sarvam-batch')).map((s) => [s.speaker, s.startMs]), [['speaker_1', 320], ['speaker_2', 3600], ['speaker_1', 6500]]);
});

test('sarvam: fatal live error message -> SttError, auth not retryable', async () => {
  const { factory, made } = sockFactory();
  const s = await createSarvam({ apiKey: 'k', socket: factory }).openLiveSession({ language: 'en', channel: 'mic' });
  let err: SttError | undefined;
  s.onError((e) => (err = e));
  made.sock!.push({ event: 'error', code: 'invalid_subscription_key', is_fatal: true, message: 'bad key', status_code: 401 });
  assert.equal(err?.code, 'auth');
  assert.equal(err?.retryable, false);
});

test('dev-fake: refuses without PBS_STT_FAKE=1', () => {
  delete process.env.PBS_STT_FAKE;
  assert.throws(() => getSpeechProvider('dev-fake'), (e: SttError) => e.code === 'not_configured');
  assert.ok(!configuredProviders().includes('dev-fake'));
});

test('dev-fake: partial and final after ~3 s of audio; finish flushes and closes clean', async () => {
  process.env.PBS_STT_FAKE = '1';
  try {
    const p = getSpeechProvider('dev-fake');
    assert.ok(configuredProviders().includes('dev-fake'));
    const s = await p.openLiveSession({ language: 'hinglish', channel: 'mic' });
    const partials: string[] = [];
    const finals: SttSegment[] = [];
    let closed: { clean: boolean } | undefined;
    s.onPartial((t) => partials.push(t));
    s.onFinal((f) => finals.push(...f));
    s.onClose((i) => (closed = i));
    for (let i = 0; i < 31; i++) s.sendAudio(new Uint8Array(3200));
    assert.equal(partials.length, 1);
    assert.equal(finals.length, 1);
    assert.deepEqual([finals[0].startMs, finals[0].endMs, finals[0].speaker], [0, 3000, 'speaker_1']);
    for (let i = 0; i < 5; i++) s.sendAudio(new Uint8Array(3200));
    await s.finish();
    assert.equal(finals.length, 2);
    assert.equal(finals[1].speaker, 'speaker_2');
    checkSegments(finals, true);
    assert.deepEqual(closed, { clean: true });

    const { jobId } = await p.transcribeFile({ filePath: audioFile, language: 'hinglish', diarize: true });
    assert.equal((await p.getFileResult(jobId)).state, 'pending');
  } finally {
    delete process.env.PBS_STT_FAKE;
  }
});
