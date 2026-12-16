// Contract checks for the test-only dev-fake provider (the real engine's tests: whisper.test.ts, live.test.ts).
// Run: pnpm tsx --test server/stt/contract.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSpeechProvider, configuredProviders } from './index';
import { SttError, type SttSegment } from './types';

const audioFile = join(mkdtempSync(join(tmpdir(), 'stt-')), 'standup.wav');
writeFileSync(audioFile, Buffer.alloc(3200));

function checkSegments(segs: SttSegment[], diarized: boolean) {
  assert.ok(segs.length > 0, 'has segments');
  for (const s of segs) {
    assert.ok(Number.isInteger(s.startMs) && Number.isInteger(s.endMs), 'integer ms');
    assert.ok(s.startMs >= 0 && s.startMs <= s.endMs, 'startMs <= endMs');
    assert.ok(s.text.length > 0 && s.text === s.text.trim(), 'non-empty trimmed text');
    if (diarized) assert.match(s.speaker ?? '', /^speaker_[1-9]\d*$/);
  }
}

test('retired speech services are unknown providers', () => {
  for (const id of ['deepgram', 'sarvam']) assert.throws(() => getSpeechProvider(id as never), (e: SttError) => e.code === 'unknown_provider');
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
