import assert from "node:assert/strict";
import { test } from "node:test";
import { limited } from "./ratelimit";

test("limited: blocks after max in the window and frees up after it", () => {
  const t = 1_000_000;
  for (let i = 0; i < 3; i++) assert.equal(limited("k1", 3, 60_000, t + i), false);
  assert.equal(limited("k1", 3, 60_000, t + 10), true);
  assert.equal(limited("k2", 3, 60_000, t + 10), false); // other keys are independent
  assert.equal(limited("k1", 3, 60_000, t + 61_000), false);
});
