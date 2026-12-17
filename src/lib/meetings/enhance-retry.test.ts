import assert from "node:assert/strict";
import { test } from "node:test";
import { ENHANCE_RETRY_MS, enhanceRetryDelay } from "./enhance";

test("enhance keeps retrying for 30 minutes, then gives up", () => {
  const t0 = 1_000_000;
  assert.equal(enhanceRetryDelay(t0, t0 + 1000), 60_000);
  assert.equal(enhanceRetryDelay(t0, t0 + 6 * 60_000), 300_000);
  // The last wait never runs past the window.
  assert.equal(enhanceRetryDelay(t0, t0 + ENHANCE_RETRY_MS - 30_000), 30_000);
  assert.equal(enhanceRetryDelay(t0, t0 + ENHANCE_RETRY_MS), null);
  // Walking the schedule covers the PRD's 30 minutes (the old 3 tries stopped at about 11).
  let now = t0, n = 0;
  for (let d = enhanceRetryDelay(t0, now); d !== null; d = enhanceRetryDelay(t0, now)) (now += d, n++);
  assert.equal(now - t0, ENHANCE_RETRY_MS);
  assert.ok(n > 3);
});
