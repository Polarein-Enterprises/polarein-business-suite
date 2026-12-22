import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { speechHealth } from './health';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collapseLoops, filterSegments } from './filter';
import { durationSeconds, groqTranscribe, resetGroq } from './groq';
import { sttSettings } from './settings';
import { keepBetween, transcribeLong } from './whisper';
import { parseServerJson, requestFields } from './whisper-server';
import type { SttSegment } from './types';

const seg = (text: string, more: Partial<SttSegment> = {}, at = 0): SttSegment => ({ startMs: at, endMs: at + 1000, text, ...more });
const texts = (s: SttSegment[]) => s.map((x) => x.text);
const e = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv;
const quiet = { noSpeechProb: 0.7, confidence: 0.2 };

test('invented lines go only when the engine doubts there was speech', () => {
  assert.deepEqual(texts(filterSegments([seg('Thank you.', quiet), seg('Subtitles by the Amara.org community', quiet), seg('धन्यवाद', quiet)])), []);
  assert.deepEqual(texts(filterSegments([seg('Thank you.', { noSpeechProb: 0.01, confidence: 0.9 })])), ['Thank you.']);
  assert.deepEqual(texts(filterSegments([seg('Thank you for watching the demo yesterday.', quiet)])), ['Thank you for watching the demo yesterday.']);
});

test('real repeated short answers stay, stuck repeats go', () => {
  assert.deepEqual(texts(filterSegments([seg('Yes.'), seg('Yes.'), seg('No.'), seg('No.')])), ['Yes.', 'Yes.', 'No.', 'No.']);
  const long = 'we will send the file on Monday';
  assert.deepEqual(texts(filterSegments([seg(long, quiet), seg(long, quiet), seg(long, quiet)])), [long]);
  assert.equal(filterSegments([1, 2, 3, 4, 5].map(() => seg('Okay.', quiet))).length, 3);
});

test('a loop inside a line is collapsed; people repeating themselves and figures are not', () => {
  assert.equal(collapseLoops('so we can so we can so we can so we can so we can start'), 'so we can start');
  assert.equal(collapseLoops('yes yes yes, we can'), 'yes yes yes, we can');
  assert.equal(collapseLoops('call 5 5 5 5 5 5 now'), 'call 5 5 5 5 5 5 now');
  assert.equal(collapseLoops('the plan the plan the plan', 2.8), 'the plan');
});

test('the vocabulary read back over silence is dropped, a real list of names is not', () => {
  const vocab = ['Aman Raj', 'Kasif', 'Polarein', 'Vareeka'];
  assert.deepEqual(texts(filterSegments([seg('Aman Raj, Kasif, Polarein, Vareeka.', quiet)], vocab)), []);
  assert.equal(filterSegments([seg('Aman Raj, Kasif, Polarein, Vareeka.', { noSpeechProb: 0.01, confidence: 0.9 })], vocab).length, 1);
  assert.equal(filterSegments([seg('Kasif will call Polarein about the invoice tomorrow.', quiet)], vocab).length, 1);
});

test("the engine's figures become confidence; settings are per language and overridable", () => {
  const [s] = parseServerJson({ language: 'en', segments: [{ start: 1, end: 2, text: ' Hello', avg_logprob: -0.5, no_speech_prob: 0.2, compression_ratio: 1.1, words: [{ start: 1, end: 2, word: ' Hello' }] }] }, 500);
  assert.ok(Math.abs(s.confidence! - Math.exp(-0.5)) < 1e-9);
  assert.equal(s.words![0].startMs, 1500);
  const fw = requestFields('hinglish', ['Aman Raj', 'A, B'], { WHISPER_ENGINE: "faster-whisper", WHISPER_MODEL_HINGLISH: "apex" } as unknown as NodeJS.ProcessEnv);
  assert.equal(fw.model, 'apex');
  assert.equal(fw.multilingual, undefined);
  assert.equal(fw.language, 'en');
  assert.equal(fw.temperature, '0,0.2,0.4,0.6,0.8,1');
  assert.equal(fw.hotwords, 'Aman Raj, A  B');
  assert.deepEqual(Object.keys(requestFields('en', ["x"], e({}))).sort(), ['language', 'response_format', 'temperature']);
  assert.equal(sttSettings('en', e({ WHISPER_DECODE_EN: '{"beam_size":8}' })).decode.beam_size, 8);
  assert.equal(sttSettings('en', e({ WHISPER_DECODE_EN: 'nonsense' })).decode.beam_size, 5);
});

test('chunks share a few seconds and every word is kept exactly once', async () => {
  const word = (i: number) => ({ startMs: i * 1000, endMs: i * 1000 + 800, text: ` w${i}` });
  assert.deepEqual(keepBetween([{ startMs: 0, endMs: 3800, text: 'w0 w1 w2 w3', words: [0, 1, 2, 3].map(word) }], 2000, 10_000).map((s) => [s.text, s.startMs]), [['w2 w3', 2000]]);
  // 70 s of "audio", a word every second; a fake engine hears the words of the slice it is given.
  const pcm = Buffer.alloc(70_000 * 32);
  let calls = 0;
  const out = await transcribeLong(pcm, 'en', [], async (slice, _l, offset) => {
    calls++;
    const words = Array.from({ length: 70 }, (_, i) => word(i)).filter((w) => w.startMs >= offset && w.endMs <= offset + slice.length / 32);
    return [{ startMs: words[0].startMs, endMs: words.at(-1)!.endMs, text: words.map((w) => w.text).join('').trim(), words }];
  }, 30_000);
  assert.ok(calls > 2);
  assert.deepEqual(out.flatMap((s) => s.text.split(' ')), Array.from({ length: 70 }, (_, i) => `w${i}`));
});

test('Groq: off without a key; a limit falls back and cools down', async () => {
  const wav = Buffer.alloc(100);
  let calls = 0;
  const http = (await import('node:http')).createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls++;
      if (calls === 1) return void res.writeHead(200).end(JSON.stringify({ language: 'English', segments: [{ start: 0, end: 1, text: ' Hi Aman', avg_logprob: -0.1 }], words: [{ start: 0, end: 0.5, word: 'Hi' }, { start: 0.5, end: 1, word: 'Aman' }] }));
      res.writeHead(429, { 'retry-after': '2m' }).end('{}');
    });
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  const port = (http.address() as { port: number }).port;
  const deps = { transport: 'http' as const, resolve: async () => ['127.0.0.1'], isPublic: () => true, checkUrl: () => ({ ok: true as const, hostname: 'api.groq.com', url: new URL(`http://api.groq.com:${port}/openai/v1/audio/transcriptions`) }) };
  try {
    resetGroq();
    assert.equal(await groqTranscribe(wav, 'en', [], 0, e({}), deps), null);
    assert.equal(calls, 0);
    const env = { GROQ_API_KEY: "test-key" } as unknown as NodeJS.ProcessEnv;
    const ok = await groqTranscribe(wav, 'en', ['Aman'], 1000, env, deps);
    assert.equal(ok![0].text, 'Hi Aman');
    assert.deepEqual(ok![0].words!.map((w) => w.startMs), [1000, 1500]);
    assert.equal(await groqTranscribe(wav, 'en', [], 0, env, deps), null);
    assert.equal(await groqTranscribe(wav, 'en', [], 0, env, deps), null);
    assert.equal(calls, 2, 'cooling down: not asked again');
    assert.equal(durationSeconds('2m59.5s'), 179.5);
    assert.equal(durationSeconds('nonsense'), null);
  } finally {
    resetGroq();
    http.close();
  }
});

test('N7: spoken figures are never collapsed', () => {
  for (const s of ['nine nine nine nine nine eight seven', 'double nine double nine double nine double nine double nine', 'नौ नौ नौ नौ नौ आठ सात', 'paanch paanch paanch paanch paanch lakh'])
    assert.equal(collapseLoops(s, 3), s);
});

test('N7: a line said again stays unless the engine doubts it and it follows closely; a doubt short of that marks it unclear', () => {
  const long = 'we will send the file on Monday';
  const sure = { noSpeechProb: 0.01, confidence: 0.9 };
  assert.equal(filterSegments([seg(long, sure), seg(long, sure, 2000)]).length, 2);
  assert.equal(filterSegments([seg(long, sure), seg(long, quiet, 600_000)]).length, 2);
  assert.equal(filterSegments([seg(long, sure), seg(long, quiet, 2000)]).length, 1);
  assert.ok(filterSegments([seg(long, sure), seg(long, sure, 2000)])[1].confidence! < 0.45);
  const vocab = ['Priya Sharma', 'Kasif', 'Rohan', 'Rohit'];
  const answer = filterSegments([seg('Priya Sharma, Kasif, Rohan and Rohit', { noSpeechProb: 0.11, confidence: 0.8 })], vocab);
  assert.equal(answer.length, 1);
  assert.ok(answer[0].confidence! < 0.45);
});

test('N8: two chunks that time a word at the cut differently neither double nor lose it', async () => {
  const pcm = Buffer.alloc(50_000 * 32);
  const said = ['so', 'the', 'price', 'is', 'fixed', 'now'];
  // chunks of 30 s are cut at 29.95 s: "price" sits on the cut
  const at = [28_900, 29_300, 29_700, 30_200, 30_600, 31_000];
  for (const [first, second] of [[-30, 30], [30, -30], [-200, 200], [200, -200]]) {
    let call = 0;
    const out = await transcribeLong(pcm, 'en', [], async () => {
      const jitter = call++ ? second : first;
      const words = said.map((w, i) => ({ text: ` ${w}`, startMs: at[i] + jitter, endMs: at[i] + 500 + jitter }));
      return [{ startMs: words[0].startMs, endMs: words.at(-1)!.endMs, text: said.join(' '), words }];
    }, 30_000);
    assert.equal(call, 2);
    assert.equal(out.map((s) => s.text).join(' '), said.join(' '), `${first}/${second}`);
  }
});

test('bench: Hinglish is decoded as Hindi in one go (per-stretch detection lost speech); a Roman fine-tune as its card says', () => {
  const s = sttSettings('hinglish', e({}));
  assert.deepEqual([s.decode.language, Boolean(s.decode.multilingual)], ['hi', false]);
  const apex = sttSettings('hinglish', e({ WHISPER_MODEL_HINGLISH: 'apex' }));
  assert.deepEqual([apex.model, apex.decode.language], ['apex', 'en']);
});

test('Hinglish gets the Hinglish model when its files are there, the main one when not, and the health line says which', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-models-'));
  const env = e({ WHISPER_ENGINE: 'faster-whisper', WHISPER_MODEL: path.join(dir, 'large-v3-turbo') });
  const line = async () => (await speechHealth(env)).checks.find((c) => c.id === 'hinglish')!;
  try {
    assert.deepEqual([sttSettings('hinglish', env).model, sttSettings('hinglish', env).decode.language], [undefined, 'hi']);
    assert.ok(!(await line()).ok && (await line()).detail.startsWith('large-v3-turbo:'));
    mkdirSync(path.join(dir, 'hinglish'));
    writeFileSync(path.join(dir, 'hinglish', 'model.bin'), 'x');
    writeFileSync(path.join(dir, 'hinglish', 'pbs-model.json'), JSON.stringify({ name: 'ZZ Winner', language: 'en' }));
    assert.deepEqual([sttSettings('hinglish', env).model, sttSettings('hinglish', env).decode.language], ['hinglish', 'en']);
    assert.equal(sttSettings('hi', env).model, undefined);
    assert.ok((await line()).ok && (await line()).detail.startsWith('ZZ Winner'));
    assert.equal(sttSettings('hinglish', e({ ...env, WHISPER_MODEL_HINGLISH: 'large-v3-turbo' })).model, 'large-v3-turbo');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a literal "nan" (a fine-tune\'s artefact) reaches no line or word; real words that contain it stay', () => {
  const w = (word: string, i: number) => ({ word, start: i, end: i + 1 });
  const out = parseServerJson({ language: 'en', segments: [
    { start: 0, end: 4, text: ' talk to a teacher.nan', words: [w(' talk', 0), w(' to', 1), w(' a', 2), w(' teacher.', 3), w('nan', 3.5)] },
    { start: 4, end: 5, text: ' nan' },
    { start: 4, end: 5, text: ' nannannan', words: [w('nan', 4), w('nan', 4.3)] },
    { start: 5, end: 6, text: ' Nan ordered naan and banana' },
  ] });
  assert.deepEqual(out.map((s) => s.text), ['talk to a teacher.', 'Nan ordered naan and banana']);
  assert.equal(out[0].words!.map((x) => x.text).join(''), ' talk to a teacher.');
});
