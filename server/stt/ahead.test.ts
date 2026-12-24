import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { aheadUntil, fromAhead, sameSound, transcribeAhead } from './ahead';
import { linkVoices, type VoicedPart } from './diarize';
import { BYTES_PER_MS, type SttSegment } from './types';
import { stitch } from './whisper';

process.env.WHISPER_ENGINE = 'faster-whisper';
process.env.PBS_AHEAD_MS = '20000';

/** Every second has a value of its own: its loudness, and the "word" the fake engine hears in it. */
const sound = (seconds: number, seed = 1) => {
  const b = Buffer.alloc(seconds * 1000 * BYTES_PER_MS);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE((((Math.floor(i / 16_000) + 1) * seed * 37) % 101) * 200 + 100, i * 2);
  return b;
};
const engine = (ran: number[]) => async (pcm: Buffer): Promise<SttSegment[]> => {
  ran.push(Math.round(pcm.length / BYTES_PER_MS / 1000));
  const out: SttSegment[] = [];
  for (let ms = 0, from = 0; ms <= pcm.length / BYTES_PER_MS; ms += 10) {
    const at = (x: number) => (x * BYTES_PER_MS < pcm.length ? pcm.readInt16LE(x * BYTES_PER_MS) : -1);
    if (at(ms) === at(from)) continue;
    const text = `w${at(from)}`;
    if (ms - from >= 500) out.push({ startMs: from, endMs: ms, text, words: [{ startMs: from, endMs: ms, text }] });
    from = ms;
  }
  return out;
};
/** Two voices, numbered the other way round in every second part. */
const voices = async (_p: Buffer, fromMs: number): Promise<VoicedPart> => {
  const flip = (fromMs / 1000) % 2 >= 1 ? 1 : 0;
  const at = fromMs / 1000;
  return { turns: [{ start: at, end: at + 8, speaker: flip }, { start: at + 8, end: at + 16, speaker: 1 - flip }], voices: [{ speaker: flip, seconds: 8, vec: [1, 0.1, 0] }, { speaker: 1 - flip, seconds: 8, vec: [0, 0.1, 1] }] };
};

test('what was transcribed during the recording is used after it, and only the rest is decoded', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-ahead-'));
  const file = path.join(dir, 'ahead.json');
  const all = sound(70);
  const ran: number[] = [];
  const run = { transcribe: engine(ran) as never, separate: voices };
  try {
    assert.equal(await transcribeAhead(all.subarray(0, 15_000 * BYTES_PER_MS), 'en', [], file, run), false, 'not a whole piece yet');
    assert.equal(await transcribeAhead(all.subarray(0, 30_000 * BYTES_PER_MS), 'en', [], file, run), true);
    assert.equal(await transcribeAhead(all.subarray(0, 60_000 * BYTES_PER_MS), 'en', [], file, run), true);
    const until = await aheadUntil(file, 'en');
    assert.ok(until > 15_000 && until <= 40_000, String(until));
    assert.equal(await aheadUntil(file, 'hi'), 0, 'another language starts over');

    ran.length = 0;
    const ahead = (await fromAhead(all, 'en', file, run))!;
    const lines = await ahead.lines(engine(ran) as never);
    assert.equal(ran.length, 1);
    assert.ok(ran[0] <= 70 - until / 1000 + 4, 'only the end, with its overlap');
    assert.deepEqual(lines.map((l) => l.text), (await engine([])(all)).map((l) => l.text), 'word for word as from the whole recording');
    assert.equal(new Set((await ahead.turns())!.map((t) => t.speaker)).size, 2, 'a voice keeps its number from part to part');

    // Other sound than it was made from: decoded as before.
    assert.equal(await fromAhead(sound(70, 5), 'en', file, run), null);
    // Off, or nothing made: the old path.
    process.env.PBS_AHEAD = '0';
    assert.equal(await fromAhead(all, 'en', file, run), null);
    delete process.env.PBS_AHEAD;
    assert.equal(await fromAhead(all, 'en', path.join(dir, 'none.json'), run), null);
    // One piece without voices: the lines still count, the voices come from the whole recording.
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    delete kept.pieces[0].part;
    (await import('node:fs')).writeFileSync(file, JSON.stringify(kept));
    assert.equal(await (await fromAhead(all, 'en', file, run))!.turns(), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sameSound: a tenth of a second off is the same, other sound is not', () => {
  const a = Array.from({ length: 200 }, (_, i) => (i * 7919) % 5);
  assert.ok(sameSound(a, a) && sameSound(a, [0, ...a.slice(0, -1)]));
  assert.ok(!sameSound(a, a.map((_, i) => (i * i) % 5)) && !sameSound(a, a.slice(0, 100)) && !sameSound([], []));
});

test('linkVoices: the same voice in several parts is one, and no more people than were invited', () => {
  const part = (at: number, ...vecs: number[][]): VoicedPart => ({ turns: vecs.map((_, i) => ({ start: at + i * 10, end: at + i * 10 + 10, speaker: i })), voices: vecs.map((vec, speaker) => ({ speaker, seconds: 10, vec })) });
  const parts = [part(0, [1, 0, 0], [0, 1, 0]), part(20, [0, 1, 0.1], [1, 0.1, 0]), part(40, [0, 0, 1])];
  assert.deepEqual(linkVoices(parts, undefined, 0.5).map((t) => t.speaker), [0, 1, 1, 0, 2]);
  assert.equal(new Set(linkVoices(parts, 2, 0.5).map((t) => t.speaker)).size, 2);
});

test('a piece that stepped over the speech at the join loses nothing the other one heard', () => {
  const said = (from: number, ...w: string[]): SttSegment[] => [{ startMs: from, endMs: from + w.length * 500, text: w.join(' '), words: w.map((text, i) => ({ text: ` ${text}`, startMs: from + i * 500, endMs: from + i * 500 + 400 })) }];
  const text = (s: SttSegment[]) => s.map((x) => x.text.trim()).join(' ');
  assert.equal(text(stitch(said(8000, 'a', 'b', 'c', 'd', 'main', 'vendor', 'se', 'baat'), said(16_000, 'budget', 'is'), 10_000)), 'a b c d main vendor se baat budget is');
  assert.equal(text(stitch(said(4000, 'a', 'b'), said(7500, 'main', 'vendor', 'se', 'baat', 'hai', 'aur'), 10_000)), 'a b main vendor se baat hai aur');
  // Both heard it, each in its own words and times: no filling, nothing twice.
  assert.equal(text(stitch(said(8000, 'a', 'b', 'c', 'd', 'e', 'f'), said(8100, 'p', 'q', 'r', 's', 't', 'u'), 10_000)), 'a b c d t u');
});
