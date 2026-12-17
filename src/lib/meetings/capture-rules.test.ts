import assert from "node:assert/strict";
import { test } from "node:test";
import { needsStopConfirm, silenceGap } from "./capture-rules";

test("stop asks only under 30 seconds", () => {
  assert.equal(needsStopConfirm(0), true);
  assert.equal(needsStopConfirm(29_999), true);
  assert.equal(needsStopConfirm(30_000), false);
});

test("silence gap starts after 5 s without frames and spans the quiet time", () => {
  assert.equal(silenceGap(1_000, 60_000, 5_999), null);
  assert.deepEqual(silenceGap(1_000, 60_000, 6_000), { startMs: 60_000, endMs: 65_000 });
  assert.deepEqual(silenceGap(1_000, 60_000, 9_000), { startMs: 60_000, endMs: 68_000 });
});
