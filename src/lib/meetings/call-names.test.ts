import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeTurns, nameLines, placeOnto } from "./call-names";

const t = (name: string, startMs: number, endMs: number) => ({ name, startMs, endMs });

test("windows of one name become one turn; another name or a long pause starts a new one", () => {
  assert.deepEqual(mergeTurns([t("Ana", 1000, 2000), t("Ana", 0, 1000), t("Bo", 1500, 2500), t("Ana", 2900, 3500), t("Ana", 9000, 9500)]), [t("Ana", 0, 3500), t("Bo", 1500, 2500), t("Ana", 9000, 9500)]);
});

test("the turns are moved onto the loud parts of the recording", () => {
  const level = Array.from({ length: 600 }, (_, i) => ((i >= 50 && i < 90) || (i >= 200 && i < 215) || (i >= 400 && i < 470) ? 1 : 0));
  assert.deepEqual(placeOnto([t("Ana", 3600, 7600), t("Bo", 18_600, 20_100), t("Ana", 38_600, 45_600)], level), { shift: 1400, rate: 1 });
  assert.deepEqual(placeOnto([], level), { shift: 0, rate: 1 });
  assert.deepEqual(placeOnto([t("Ana", 0, 1000)], []), { shift: 0, rate: 1 });
});

test("sound that runs slower than the call's clock: the turns fit at the start and at the end", () => {
  // 40 minutes, a turn every 7 to 31 seconds; the sound is 1.4% longer and starts 4 seconds early.
  const turns: ReturnType<typeof t>[] = [];
  for (let at = 5000, i = 0; at < 2_400_000; at += 7000 + ((i * 7919) % 24_000), i++) turns.push(t(i % 2 ? "Ana" : "Bo", at, at + 2000 + ((i * 3571) % 4000)));
  const real = (ms: number) => ms * 1.014 - 4000;
  const level = Array.from({ length: 24_400 }, (_, i) => (turns.some((x) => i * 100 >= real(x.startMs) && i * 100 < real(x.endMs)) ? 1 : 0));
  const { shift, rate } = placeOnto(turns, level);
  for (const x of turns) assert.ok(Math.abs(x.startMs * rate + shift - real(x.startMs)) <= 300);
});

test("a line gets the name shown longest; an unshown line takes its voice's name only when that voice is one person", () => {
  const line = (voice: string, startMs: number, endMs: number) => ({ voice, startMs, endMs });
  const lines = [line("speaker_1", 0, 5000), line("speaker_1", 20_000, 21_000), line("speaker_2", 5000, 9000), line("speaker_2", 9000, 13_000), line("speaker_2", 30_000, 31_000), line("speaker_3", 40_000, 41_000)];
  assert.deepEqual(nameLines(lines, [t("Ana", 0, 4000), t("Bo", 3500, 9000), t("Cy", 9000, 13_000)]), ["Ana", "Ana", "Bo", "Cy", undefined, undefined]);
});
