import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignSpeakers } from './diarize';
import { availableParallelism } from 'node:os';
import { buildWhisperArgs, chunkMs, chunkPieces, createWhisper, parseWhisperJson, whisperAvailable } from './whisper';
import { buildServerArgs, parallel } from './whisper-server';

test('whisper command: private, 4 threads, language per meeting, JSON out', () => {
  const a = buildWhisperArgs({ model: '/m.bin', wav: '/a.wav', outBase: '/o', language: 'hinglish' });
  assert.deepEqual(a, ['-m', '/m.bin', '-f', '/a.wav', '-l', 'auto', '-t', '4', '-oj', '-of', '/o', '-np']);
  assert.equal(buildWhisperArgs({ model: 'm', wav: 'w', outBase: 'o', language: 'hi' })[5], 'hi');
});

test('whisper json -> segments (offset applied, noise markers dropped)', () => {
  const json = { result: { language: 'hi' }, transcription: [{ offsets: { from: 0, to: 1500 }, text: ' नमस्ते ' }, { offsets: { from: 1500, to: 2000 }, text: ' [BLANK_AUDIO]' }, { offsets: { from: 2000, to: 3000 }, text: ' (music)' }, { offsets: { from: 3000, to: 4000 }, text: ' ok' }] };
  assert.deepEqual(parseWhisperJson(json, 10_000), [
    { startMs: 10_000, endMs: 11_500, text: 'नमस्ते', language: 'hi' },
    { startMs: 13_000, endMs: 14_000, text: 'ok', language: 'hi' },
  ]);
  assert.deepEqual(parseWhisperJson({}), []);
});

test('speakers: most overlap wins, numbered by first appearance', () => {
  const seg = (s: number, e: number) => ({ startMs: s, endMs: e, text: 'x' });
  const turns = [{ start: 0, end: 5, speaker: 7 }, { start: 5, end: 9, speaker: 2 }, { start: 9, end: 12, speaker: 7 }];
  const out = assignSpeakers([seg(0, 4800), seg(4000, 8000), seg(9500, 11000), seg(12500, 13000)], turns);
  assert.deepEqual(out.map((s) => s.speaker), ['speaker_1', 'speaker_2', 'speaker_1', 'speaker_1']);
  assert.deepEqual(assignSpeakers([seg(0, 1)], []), [seg(0, 1)]);
});

test('whisper real run (needs WHISPER_MODEL and whisper-cli)', { skip: !whisperAvailable() }, async () => {
  const p = createWhisper();
  const { jobId } = await p.transcribeFile({ filePath: '/dev/null', language: 'en', diarize: false });
  const r = await p.getFileResult(jobId);
  assert.ok(r.state === 'pending' || r.state === 'failed'); // not audio: must not crash the process
});

test('faster-whisper chunks: whole recording covered, cut at the quiet spot', () => {
  const pcm = Buffer.alloc(2500 * 32, 0x40); // 2.5 s of sound
  pcm.fill(0, 800 * 32, 900 * 32); // quiet from 0.8 s to 0.9 s
  assert.deepEqual(chunkPieces(pcm, 1000, 500), [{ startMs: 0, endMs: 850 }, { startMs: 850, endMs: 1800 }, { startMs: 1800, endMs: 2500 }]);
  assert.deepEqual(chunkPieces(pcm.subarray(0, 600 * 32), 1000, 500), [{ startMs: 0, endMs: 600 }]);
});

test('chunks for several at once: a multiple of n, about equal; one at a time stays at 10 minutes', () => {
  const min = 60_000;
  assert.equal(chunkMs(27 * min, 1), 10 * min);
  assert.equal(chunkMs(200 * min, 1), 10 * min);
  const total = 26 * min + 43_000;
  assert.equal(chunkMs(total, 4), Math.ceil(total / 4) + 15_000);
  const pcm = Buffer.alloc(total * 32);
  assert.equal(chunkPieces(pcm, chunkMs(total, 4)).length, 4);
  assert.equal(chunkPieces(pcm).length, 3, 'as before');
  assert.equal(chunkMs(2 * min, 4), min); // never under a minute
  assert.equal(chunkMs(120 * min, 4), 465_000); // 16 chunks, none over the 10 minutes a request may hold
  assert.equal(chunkPieces(Buffer.alloc(120 * min * 32), chunkMs(120 * min, 4)).length, 16);
  assert.equal(chunkPieces(Buffer.alloc(90 * min * 32), chunkMs(90 * min, 4)).length, 12);
});

test('how many at once: faster-whisper on this machine only, and --workers only for it', () => {
  const fw = { WHISPER_ENGINE: 'faster-whisper', PBS_AHEAD: '0' } as unknown as NodeJS.ProcessEnv;
  assert.equal(parallel({ ...fw, PBS_AHEAD: undefined }), 1, 'transcribed while it runs: all threads on one piece');
  assert.equal(parallel(fw), Math.min(4, availableParallelism()));
  assert.equal(parallel({ ...fw, WHISPER_PARALLEL: '2' }), 2);
  assert.equal(parallel({ ...fw, WHISPER_PARALLEL: '0' }), Math.min(4, availableParallelism()));
  assert.equal(parallel({ ...fw, WHISPER_PARALLEL: '1.5' }), Math.min(4, availableParallelism()));
  assert.equal(parallel({ ...fw, WHISPER_SERVER_URL: 'http://stt:8178' }), 1);
  assert.equal(parallel({ ...fw, WHISPER_SERVER_URL: 'http://stt:8178', WHISPER_PARALLEL: '3' }), 3);
  assert.equal(parallel({} as NodeJS.ProcessEnv), 1);
  assert.equal(parallel({ WHISPER_PARALLEL: '4' } as unknown as NodeJS.ProcessEnv), 1, 'whisper.cpp takes one');
  const plain = buildServerArgs({ model: '/m', port: 9000, threads: 4 });
  assert.ok(!plain.includes('--workers'));
  assert.deepEqual(buildServerArgs({ model: '/m', port: 9000, threads: 4, workers: 4 }), [...plain, '--workers', '4']);
});
