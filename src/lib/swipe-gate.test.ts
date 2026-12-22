import assert from "node:assert/strict";
import test from "node:test";
import { swipeGate } from "./swipe-gate";

/** A swipe: deltas rising then falling, one event every 16 ms, then a long inertia tail. */
function swipe(start: number, peak = 40, tail = 60): { dx: number; t: number }[] {
  const out: { dx: number; t: number }[] = [];
  let t = start;
  for (const d of [2, 5, 10, 20, peak, peak, 30, 22]) out.push({ dx: d, t: (t += 16) });
  for (let i = 0, d = 20; i < tail; i++, d = Math.max(1, d * 0.93)) out.push({ dx: Math.round(d), t: (t += 16) });
  return out;
}
const moves = (g: ReturnType<typeof swipeGate>, evs: { dx: number; t: number }[]) => evs.map((e) => g.feed(e.dx, e.t)).filter((m) => m !== 0);

test("one swipe with its inertia moves one range", () => {
  assert.deepEqual(moves(swipeGate(), swipe(0)), [1]);
});

test("a second swipe started while the first one's inertia still runs moves again (the bug)", () => {
  const g = swipeGate();
  const first = swipe(0, 40, 40); // inertia cut short by the next touch
  const second = swipe(first.at(-1)!.t + 16);
  assert.deepEqual(moves(g, [...first, ...second]), [1, 1]);
});

test("three quick swipes move three ranges", () => {
  const g = swipeGate();
  let evs: { dx: number; t: number }[] = [];
  for (let i = 0; i < 3; i++) evs = evs.concat(swipe(evs.at(-1)?.t ?? 0, 40, 30));
  assert.deepEqual(moves(g, evs), [1, 1, 1]);
});

test("a swipe back the other way during inertia moves back", () => {
  const g = swipeGate();
  const first = swipe(0, 40, 30);
  const back = swipe(first.at(-1)!.t + 16).map((e) => ({ ...e, dx: -e.dx }));
  assert.deepEqual(moves(g, [...first, ...back]), [1, -1]);
});

test("a pause after the inertia ends unlocks too, and small jitter never moves", () => {
  const g = swipeGate();
  assert.deepEqual(moves(g, swipe(0)), [1]);
  assert.deepEqual(moves(g, swipe(10_000)), [1]);
  assert.deepEqual(moves(g, [1, 2, 1, 2, 1].map((dx, i) => ({ dx, t: 20_000 + i * 16 }))), []);
});
