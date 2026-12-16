import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeTinySpeakers } from './diarize';

test('a voice with a few seconds of speech folds into the nearest big voice', () => {
  const turns = [
    { start: 0, end: 60, speaker: 0 },
    { start: 60, end: 120, speaker: 1 },
    { start: 62, end: 64, speaker: 2 }, // 2 s blip inside speaker 1's stretch
    { start: 130, end: 190, speaker: 0 },
  ];
  assert.deepEqual(mergeTinySpeakers(turns).map((t) => t.speaker), [0, 1, 1, 0]);
  assert.equal(mergeTinySpeakers(turns.slice(0, 2)).length, 2); // two real voices stay
});
