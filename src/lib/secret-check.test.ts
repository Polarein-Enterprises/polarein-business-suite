import assert from "node:assert/strict";
import { test } from "node:test";
import { assertStrongSecret, isStrongSecret, weakSecretReason } from "./secret-check";

test("secrets: missing, short and placeholder values are rejected", () => {
  assert.equal(weakSecretReason(undefined), "is not set");
  assert.match(weakSecretReason("short")!, /shorter than 32/);
  assert.match(weakSecretReason("change-me-run-openssl-rand-hex-32")!, /placeholder/);
  assert.match(weakSecretReason("CHANGE-ME-run-openssl-rand-hex-32-xx")!, /placeholder/);
  assert.equal(isStrongSecret("a".repeat(32)), true);
  assert.throws(() => assertStrongSecret("APP_SECRET", "x"), /APP_SECRET is shorter/);
  assert.equal(assertStrongSecret("APP_SECRET", "a".repeat(40)), "a".repeat(40));
});
