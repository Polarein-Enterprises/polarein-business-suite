import assert from "node:assert/strict";
import { test } from "node:test";
import { isNewBuild, isStaleAction } from "./version-skew";

test("a different server build id means reload; same or unknown does not", () => {
  assert.equal(isNewBuild("a", "b"), true);
  assert.equal(isNewBuild("a", "a"), false);
  assert.equal(isNewBuild("a", null), false);
  assert.equal(isNewBuild("a", ""), false);
});

test("recognises the stale server action error", () => {
  assert.equal(isStaleAction(new Error('Failed to find Server Action "4012ab". This request might be from an older or newer deployment.')), true);
  assert.equal(isStaleAction(new Error("Network down")), false);
  assert.equal(isStaleAction("Failed to find Server Action"), true);
});
