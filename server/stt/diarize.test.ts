import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assignSpeakers, diarize, mergeTinySpeakers, speakerTurns, splitAtTurns, splitLines } from './diarize';

test('a voice with a few seconds of speech folds into the nearest big voice', () => {
  const turns = [
    { start: 0, end: 60, speaker: 0 },
    { start: 60, end: 120, speaker: 1 },
    { start: 62, end: 64, speaker: 2 }, // 2 s blip inside speaker 1's stretch
    { start: 130, end: 190, speaker: 0 },
  ];
  assert.deepEqual(mergeTinySpeakers(turns).map((t) => t.speaker), [0, 1, 1, 0]);
  assert.equal(mergeTinySpeakers(turns.slice(0, 2)).length, 2); // two real voices stay
  // Someone who says one sentence in an hour is still a person.
  const quiet = [{ start: 0, end: 1800, speaker: 0 }, { start: 1800, end: 1806, speaker: 1 }, { start: 1806, end: 3600, speaker: 2 }];
  assert.deepEqual(mergeTinySpeakers(quiet).map((t) => t.speaker), [0, 1, 2]);
});

test('a line is cut at pauses, and a long one at sentence ends, so each voice gets its own (Apex writes one line per chunk)', () => {
  const said = 'Hello there. How are you? I am fine.'.split(' ');
  const at = [0, 500, 5000, 5500, 6000, 13_000, 13_300, 13_600];
  const words = said.map((w, i) => ({ text: ` ${w}`, startMs: at[i], endMs: at[i] + 300 }));
  const line = { startMs: 0, endMs: 13_900, text: said.join(' '), words, confidence: 0.9, unsure: ['fine.'] };
  const out = splitLines([line]);
  assert.deepEqual(out.map((s) => [s.startMs, s.text]), [[0, 'Hello there.'], [5000, 'How are you?'], [13_000, 'I am fine.']]);
  assert.deepEqual(out.map((s) => s.words!.length), [2, 3, 3]);
  assert.ok(out.every((s) => s.confidence === 0.9));
  // no word times, or nothing to cut: left as it is
  assert.deepEqual(splitLines([{ startMs: 0, endMs: 60_000, text: 'a. b.' }]).length, 1);
  assert.equal(splitLines([{ ...line, words: words.slice(0, 2), text: 'Hello there.', endMs: 800 }]).length, 1);
});

const said = (at: [number, string][]) => {
  const words = at.map(([t, w]) => ({ text: ` ${w}`, startMs: t, endMs: t + 300 }));
  return { startMs: words[0].startMs, endMs: words.at(-1)!.endMs, text: at.map(([, w]) => w).join(' '), words };
};

test('a line across a change of speaker is cut between the words, however short the pause; a stray word does not cut it', () => {
  const line = said([[0, 'sentence'], [400, 'would'], [800, 'not'], [1200, 'be'], [1600, 'completed'], [2000, 'memorable'], [2400, 'festival'], [2800, 'is']]);
  const turns = [{ start: 0, end: 1.95, speaker: 0 }, { start: 1.95, end: 3.2, speaker: 1 }];
  assert.deepEqual(splitAtTurns([line], turns).map((s) => s.text), ['sentence would not be completed', 'memorable festival is']);
  assert.deepEqual(assignSpeakers(splitAtTurns([line], turns), turns).map((s) => s.speaker), ['speaker_1', 'speaker_2']);
  // one short word the separator gave to someone else stays where it is
  assert.equal(splitAtTurns([line], [{ start: 0, end: 1.2, speaker: 0 }, { start: 1.2, end: 1.55, speaker: 1 }, { start: 1.55, end: 3.2, speaker: 0 }]).length, 1);
  assert.equal(splitAtTurns([{ startMs: 0, endMs: 9, text: 'no words' }], turns).length, 1);
});

test('the first word after a pause goes with the sentence it starts, not with the voice before it; a short answer keeps its own voice', () => {
  const before = said([[0, 'climate'], [400, 'system.']]);
  const line = (first: string) => said([[1300, first], [1800, "it's"], [2200, 'an'], [2600, 'environment']]);
  const turns = [{ start: 0, end: 1.7, speaker: 0 }, { start: 1.7, end: 3, speaker: 1 }];
  const texts = (segs: Parameters<typeof splitAtTurns>[0]) => splitAtTurns(segs, turns).map((s) => s.text);
  assert.deepEqual(texts([before, line('And')]), ['climate system.', "And it's an environment"]);
  assert.deepEqual(assignSpeakers(splitAtTurns([before, line('And')], turns), turns).map((s) => s.speaker), ['speaker_1', 'speaker_2']);
  assert.deepEqual(texts([before, line('Yes.')]), ['climate system.', 'Yes.', "it's an environment"]);
  // the pause hidden in a stretched word: a new sentence after a finished one is a start too
  assert.deepEqual(texts([{ ...before, endMs: 1300 }, line('It')]), ['climate system.', "It it's an environment"]);
  // another person's short opening, inside a turn of its own that starts with it, keeps its line and its voice
  const opening = said([[0, 'main'], [400, 'karunga'], [800, 'theek'], [1200, 'hai'], [1600, 'bhej'], [2000, 'do']]);
  const own = [{ start: 0, end: 0.75, speaker: 1 }, { start: 0.75, end: 2.4, speaker: 0 }];
  assert.deepEqual(splitAtTurns([opening], own).map((s) => s.text), ['main karunga', 'theek hai bhej do']);
  assert.deepEqual(assignSpeakers(splitAtTurns([opening], own), own).map((s) => s.speaker), ['speaker_1', 'speaker_2']);
  assert.deepEqual(splitAtTurns([before, { ...opening, ...said([[1300, 'main'], [1700, 'karunga'], [2100, 'theek'], [2500, 'hai']]) }], [{ start: 0, end: 0.8, speaker: 0 }, { start: 1.25, end: 2.05, speaker: 1 }, { start: 2.05, end: 3, speaker: 0 }]).map((s) => s.text), ['climate system.', 'main karunga', 'theek hai']);
  // no pause: the word is the end of what the first voice was saying
  assert.deepEqual(texts([{ ...before, endMs: 1200 }, line('here')]), ['climate system.', 'here', "it's an environment"]);
});

test("the attendee count is a ceiling hint: more voices than people are asked again with the count, fewer are believed", async () => {
  const asked: number[] = [];
  const run = (found: number) => async (_w: string, _d: number, n = -1) => {
    asked.push(n);
    return Array.from({ length: n > 0 ? n : found }, (_, i) => ({ start: i * 20, end: i * 20 + 19, speaker: i }));
  };
  assert.equal((await speakerTurns('a.wav', 100_000, { expected: 2 }, run(3))).length, 2);
  assert.deepEqual(asked, [-1, 2]);
  assert.equal((await speakerTurns('a.wav', 100_000, { expected: 5 }, run(3))).length, 3);
  assert.equal((await speakerTurns('a.wav', 100_000, {}, run(3))).length, 3);
});

test('separation uses its own speaker model when the file is there (voice profiles keep theirs), else the old one', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pbs-voices-'));
  const cli = path.join(dir, 'cli.cjs');
  writeFileSync(cli, 'console.log(JSON.stringify(process.argv.slice(2)))');
  const own = path.join(dir, 'own.onnx');
  Object.assign(process.env, { PBS_DIARIZE_CLI: cli, SHERPA_SEGMENTATION_MODEL: 'seg', SHERPA_EMBEDDING_MODEL: 'profiles.onnx', SHERPA_DIARIZE_MODEL: own });
  const used = async () => ((await diarize('a.wav', 1000)) as unknown as string[]).filter((_, i) => i === 2 || i === 4);
  try {
    assert.deepEqual(await used(), ['profiles.onnx', '0.85'], 'not downloaded yet');
    writeFileSync(own, 'x');
    assert.deepEqual(await used(), [own, '0.8']);
  } finally {
    for (const k of ['PBS_DIARIZE_CLI', 'SHERPA_SEGMENTATION_MODEL', 'SHERPA_EMBEDDING_MODEL', 'SHERPA_DIARIZE_MODEL']) delete process.env[k];
    rmSync(dir, { recursive: true, force: true });
  }
});
