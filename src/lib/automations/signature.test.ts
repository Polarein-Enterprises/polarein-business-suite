import assert from "node:assert/strict";
import { test } from "node:test";
import { signWebhook, verifyWebhook } from "./signature";

const now = new Date("2026-12-22T10:00:00Z");
const after = (s: number) => new Date(now.getTime() + s * 1000);

test("a webhook signature: right secret and body, within five minutes", () => {
  const h = signWebhook("s1", '{"a":1}', now);
  assert.match(h, /^t=\d+,v1=[0-9a-f]{64}$/);
  assert.ok(verifyWebhook("s1", '{"a":1}', h, now));
  assert.ok(verifyWebhook("s1", new TextEncoder().encode('{"a":1}'), h, after(300)));
  assert.equal(verifyWebhook("s1", '{"a":1}', h, after(301)), null, "too old");
  assert.equal(verifyWebhook("s1", '{"a":1}', h, after(-301)), null, "from the future");
  assert.equal(verifyWebhook("s2", '{"a":1}', h, now), null, "wrong secret");
  assert.equal(verifyWebhook("s1", '{"a":2}', h, now), null, "changed body");
  assert.equal(verifyWebhook("", '{"a":1}', signWebhook("", '{"a":1}', now), now), null, "no secret");
  for (const bad of [null, "", "v1=abc", "t=abc,v1=00", `t=${now.getTime() / 1000}`, "x".repeat(2000)]) assert.equal(verifyWebhook("s1", "{}", bad, now), null);
  const moved = h.replace(/t=\d+/, `t=${now.getTime() / 1000 + 1}`);
  assert.equal(verifyWebhook("s1", '{"a":1}', moved, now), null, "the time is signed");
  assert.ok(verifyWebhook("s1", '{"a":1}', `${h.split(",")[0]},v1=${"0".repeat(64)},${h.split(",")[1]}`, now), "any of several v1");
});
