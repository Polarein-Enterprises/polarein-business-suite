import assert from "node:assert/strict";
import { test } from "node:test";
import { canDownload, isBusy, sizeText, stateOf } from "./rules";

const now = Date.parse("2026-12-22T12:00:00Z");
const row = (status: string, expiresAt: string | null = null, mine = true) => ({ status, expiresAt, mine });

test("only my own ready, unexpired export can be downloaded", () => {
  const later = "2026-12-23T00:00:00Z";
  assert.equal(canDownload(row("ready", later), now), true);
  assert.equal(canDownload(row("ready", later, false), now), false);
  assert.equal(canDownload(row("downloaded", later), now), false);
  assert.equal(canDownload(row("ready", "2026-12-22T11:59:00Z"), now), false);
  assert.equal(stateOf(row("ready", "2026-12-22T11:59:00Z"), now), "expired");
});

test("refreshing runs only while something is being made", () => {
  assert.equal(isBusy([row("downloaded"), row("running")]), true);
  assert.equal(isBusy([row("queued")]), true);
  assert.equal(isBusy([row("ready"), row("failed")]), false);
});

test("sizes read in KB, MB and GB", () => {
  assert.equal(sizeText(10), "1 KB");
  assert.equal(sizeText(5 * 1024 ** 2), "5.0 MB");
  assert.equal(sizeText(1.5 * 1024 ** 3), "1.5 GB");
});
