import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SpeakerClusters, alignLabels, assignProfiles, cosine, matchProfile, meanEmbedding } from './cluster';
import { buildServerArgs, parseServerJson } from './whisper-server';
import { packPieces, wavBytes, wavPcm } from './whisper';
import { knownProvider } from '../../src/server/meetings/providers';

// Two "voices": different directions in a 6-number space, each with a little noise.
const voice = (dir: number[], noise = 0.05, seed = 1) => dir.map((x, i) => x + noise * Math.sin(seed * 7 + i * 3));
const A = [1, 0.2, 0, 0.1, 0, 0];
const B = [0, 0.1, 1, 0, 0.3, 0];
const C = [0, 0, 0.1, 1, 0, 0.9];

test('clusters: same voice joins, new voice opens a speaker, numbered by first appearance', () => {
  const c = new SpeakerClusters(0.5);
  const seq = [A, A, B, A, B, C].map((v, i) => c.assign(voice(v, 0.05, i), 3000));
  assert.deepEqual(seq.map((s) => s.label), ['speaker_1', 'speaker_1', 'speaker_2', 'speaker_1', 'speaker_2', 'speaker_3']);
  assert.deepEqual(seq.map((s) => s.isNew), [true, false, true, false, false, true]);
});

test('clusters: short or unembedded pieces never open a speaker', () => {
  const c = new SpeakerClusters(0.5);
  assert.equal(c.assign(null, 500).label, 'speaker_1'); // nobody known yet
  assert.equal(c.assign(voice(A), 3000).label, 'speaker_1'); // first real voice becomes speaker_1
  assert.equal(c.assign(voice(B), 1200).label, 'speaker_1', 'a 1.2 s clip of another voice is too noisy to split on');
  assert.equal(c.assign(null, 400).label, 'speaker_1', 'no embedding: the previous speaker');
  assert.equal(c.assign(voice(B), 3000).label, 'speaker_2', 'a long clip of the other voice does');
  assert.equal(c.assign(null, 400).label, 'speaker_2');
  assert.equal(c.centroids().length, 2);
});

test('threshold is configurable', () => {
  const lenient = new SpeakerClusters(0.0);
  assert.equal(lenient.assign(voice(A), 3000).label, 'speaker_1');
  assert.equal(lenient.assign(voice(B), 3000).label, 'speaker_1', 'threshold 0: everything is one voice');
});

test('profile matching: best above the threshold; one profile per speaker and one speaker per profile', () => {
  const profiles = [{ id: 'ann', vec: voice(A, 0.02, 9) }, { id: 'bob', vec: voice(B, 0.02, 4) }];
  assert.equal(matchProfile(voice(A, 0.06, 2), profiles, 0.55)?.id, 'ann');
  assert.equal(matchProfile(voice(C), profiles, 0.55), null, 'a stranger matches nobody');
  assert.equal(matchProfile(voice(A), profiles, 0.999), null, 'threshold is honoured');
  const got = assignProfiles([{ label: 'speaker_1', vec: voice(A) }, { label: 'speaker_2', vec: voice(A, 0.1, 5) }, { label: 'speaker_3', vec: voice(C) }], profiles, 0.55);
  assert.equal(got.length, 1, 'two speakers cannot both be Ann, and Bob is not in the room');
  assert.deepEqual([got[0].id, got[0].label], ['ann', 'speaker_1']);
  assert.ok(Math.abs(cosine(meanEmbedding([[2, 0], [0, 2]]), [1, 1]) - 1) < 1e-9, 'enrolment averages normalised windows');
});

test('Stop-time clean-up keeps live numbers when they mostly agree, and never collides', () => {
  // whole-file pass numbered the speakers the other way round; the live labels are what people already saw
  const finals = ['speaker_1', 'speaker_1', 'speaker_2', 'speaker_2', 'speaker_2'];
  const lives = ['speaker_2', 'speaker_2', 'speaker_1', 'speaker_1', 'speaker_1'];
  const m = alignLabels(finals, lives);
  assert.equal(m.get('speaker_1'), 'speaker_2');
  assert.equal(m.get('speaker_2'), 'speaker_1');
  // a final speaker with no clear live label gets the next free number
  const m2 = alignLabels(['speaker_1', 'speaker_2', 'speaker_2'], ['speaker_1', 'speaker_2', 'speaker_3']);
  assert.equal(m2.get('speaker_1'), 'speaker_1');
  assert.ok(m2.get('speaker_2') && m2.get('speaker_2') !== 'speaker_1');
  assert.equal(new Set(m2.values()).size, 2);
});

test('upload/VAD boundaries: pieces pack into windows and split at long gaps', () => {
  const p = (a: number, b: number) => ({ startMs: a, endMs: b });
  assert.deepEqual(packPieces([p(0, 3000), p(3500, 6000), p(6400, 9000)], 12_000, 1000), [p(0, 9000)]);
  assert.deepEqual(packPieces([p(0, 3000), p(5000, 8000)], 12_000, 1000), [p(0, 3000), p(5000, 8000)], 'a 2 s pause starts a new window');
  assert.deepEqual(packPieces([p(0, 8000), p(8200, 14_000)], 12_000, 1000), [p(0, 8000), p(8200, 14_000)], 'a window never exceeds its limit');
  assert.deepEqual(packPieces([]), []);
});

test('WAV helpers: header round-trip, chunk walk skips LIST', () => {
  const pcm = Buffer.from([1, 0, 2, 0, 3, 0]);
  assert.deepEqual(wavPcm(wavBytes(pcm)), pcm);
  const w = wavBytes(pcm);
  const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('INFO')]);
  assert.deepEqual(wavPcm(Buffer.concat([w.subarray(0, 36), list, w.subarray(36)])), pcm);
});

test('whisper-server: arguments and verbose_json parsing', () => {
  const a = buildServerArgs({ model: '/m.bin', port: 9000 });
  assert.deepEqual(a.slice(0, 6), ['-m', '/m.bin', '--host', '127.0.0.1', '--port', '9000']);
  assert.ok(a.includes('-ac') && a[a.indexOf('-ac') + 1] === '640', 'short windows keep it fast');
  const segs = parseServerJson({ language: 'hindi', segments: [{ text: ' नमस्ते ', start: 0.5, end: 1.5 }, { text: ' [BLANK_AUDIO]', start: 2, end: 3 }] }, 10_000);
  assert.deepEqual(segs, [{ startMs: 10_500, endMs: 11_500, text: 'नमस्ते', language: 'hi' }]);
  assert.deepEqual(parseServerJson({ language: 'english', text: ' Hi.', duration: 1.2 }), [{ startMs: 0, endMs: 1200, text: 'Hi.', language: 'en' }]);
  assert.deepEqual(parseServerJson({ language: 'hindi', segments: [{ text: ' कल फ्रा', start: 0, end: 1 }, { text: 'इडे तक', start: 1, end: 2 }, { text: ' ठीक', start: 2, end: 3 }] }).map((x) => x.text), ['कल फ्राइडे तक', 'ठीक'], 'a split inside a word is joined');
  assert.deepEqual(parseServerJson({}), []);
});

test('retired provider ids read as whisper', () => {
  assert.equal(knownProvider('deepgram'), 'whisper');
  assert.equal(knownProvider('sarvam'), 'whisper');
  assert.equal(knownProvider('whisper'), 'whisper');
  assert.equal(knownProvider('dev-fake'), 'dev-fake');
});
