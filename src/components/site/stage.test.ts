/* pnpm exec tsx --test src/components/site/stage.test.ts */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isLate, LENGTH, stageAt, STOPS } from "./stage";
import { ENDS, leaves, ORDERS, type Step } from "./workflow";

test("every scene holds between its marks, and scrolling never goes back a scene", () => {
  STOPS.forEach((s, n) => {
    assert.equal(stageAt(s.from), n);
    assert.equal(stageAt(s.to), n);
  });
  let last = stageAt(-1);
  assert.equal(last, 0);
  for (let y = 0; y <= LENGTH; y += 0.01) {
    const now = stageAt(y);
    assert.ok(now >= last && now - last < 0.1, `jump at ${y}`);
    last = now;
  }
  assert.equal(stageAt(99), STOPS.length - 1);
});

test("the pointer presses only in the later part of a scene", () => {
  assert.equal(isLate(STOPS[2].from), false);
  assert.equal(isLate(STOPS[2].to), true);
  assert.equal(isLate((STOPS[2].to + STOPS[3].from) / 2), false);
});

test("every order ends at accounts, or at sales when the manager refuses it", () => {
  for (const order of ORDERS) {
    for (const limit of [10_000, 50_000, 200_000]) {
      const steps: Step[] = ["start"];
      for (let line = leaves("start", order, limit); line; line = leaves(steps.at(-1)!, order, limit)) steps.push(ENDS[line]);
      assert.equal(steps.includes("approval"), order.amount > limit);
      assert.equal(steps.at(-1), order.refused && order.amount > limit ? "sales" : "accounts");
    }
  }
});

test("the public page names no other product and keeps to professional English", () => {
  const words = readFileSync("messages/en/site.json", "utf8");
  assert.doesNotMatch(words, /notion|reckon|relayforge|track|\b(kal|tak|bhej|hai|hain|ke|ka|ki|aur|karo)\b/i);
});
