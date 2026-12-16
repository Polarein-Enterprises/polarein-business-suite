import assert from "node:assert/strict";
import { test } from "node:test";
import { ttlCache } from "./ttl-cache";

test("cached until dropped: an edited template is read fresh next time", async () => {
  let version = 1;
  let loads = 0;
  const c = ttlCache<number>(20 * 60_000, () => 0);
  const load = async () => (loads++, version);
  assert.equal(await c.get("ws", load), 1);
  version = 2; // template edited in the database
  assert.equal(await c.get("ws", load), 1, "still the cached copy");
  c.drop("ws"); // what every template write does
  assert.equal(await c.get("ws", load), 2);
  assert.equal(loads, 2);
});

test("expires after the TTL; a failed load is not kept", async () => {
  let t = 0;
  let n = 0;
  const c = ttlCache<number>(1000, () => t);
  const load = async () => ++n;
  await c.get("k", load);
  t = 999;
  assert.equal(await c.get("k", load), 1);
  t = 1000;
  assert.equal(await c.get("k", load), 2);
  await assert.rejects(c.get("bad", async () => Promise.reject(new Error("x"))));
  assert.equal(await c.get("bad", async () => 7), 7);
});
