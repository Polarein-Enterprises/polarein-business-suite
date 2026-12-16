import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignSpeakers } from './diarize';
import { buildWhisperArgs, createWhisper, parseWhisperJson, whisperAvailable } from './whisper';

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
