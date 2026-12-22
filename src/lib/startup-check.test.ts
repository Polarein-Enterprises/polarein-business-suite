import assert from "node:assert/strict";
import { test } from "node:test";
import { assertProductionConfig, productionConfigProblems } from "./startup-check";

const strong = "a".repeat(40);

test("startup check: development is never blocked", () => {
  assert.deepEqual(productionConfigProblems({ NODE_ENV: "development", PBS_DEV_AUTOLOGIN: "1" }), []);
});

test("startup check: production needs strong secrets and no dev autologin", () => {
  assert.deepEqual(productionConfigProblems({ NODE_ENV: "production", APP_SECRET: strong, COLLAB_SECRET: strong }), []);
  assert.equal(productionConfigProblems({ NODE_ENV: "production", APP_SECRET: strong, COLLAB_SECRET: strong, PBS_DEV_AUTOLOGIN: "1" }).length, 1);
  assert.deepEqual(productionConfigProblems({ NODE_ENV: "production", APP_SECRET: strong, COLLAB_SECRET: strong, PBS_DEV_AUTOLOGIN: "1", PBS_PLAIN_HTTP: "1" }), []);
  const bad = productionConfigProblems({ NODE_ENV: "production", APP_SECRET: "change-me-run-openssl-rand-hex-32", COLLAB_SECRET: "short" });
  assert.equal(bad.length, 2);
  assert.throws(() => assertProductionConfig({ NODE_ENV: "production" }), /APP_SECRET is not set/);
});
