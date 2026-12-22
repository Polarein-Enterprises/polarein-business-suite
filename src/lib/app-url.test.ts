import assert from "node:assert/strict";
import { test } from "node:test";
import { isLocalHostname, resolveAppOrigin } from "./app-url";

test("app origin: APP_URL wins, with trailing slashes trimmed", () => {
  assert.equal(resolveAppOrigin("evil.example", { APP_URL: "https://pbs.example.com//" }), "https://pbs.example.com");
  assert.equal(resolveAppOrigin("evil.example", { APP_URL: "https://pbs.example.com", NODE_ENV: "production" }), "https://pbs.example.com");
});

test("app origin: production without APP_URL has none, whatever the Host header says", () => {
  assert.equal(resolveAppOrigin("localhost:3100", { NODE_ENV: "production" }), null);
});

test("app origin: development falls back only to localhost and private addresses", () => {
  const dev = { NODE_ENV: "development" };
  assert.equal(resolveAppOrigin("localhost:3100", dev), "http://localhost:3100");
  assert.equal(resolveAppOrigin("127.0.0.1:3100", dev), "http://127.0.0.1:3100");
  assert.equal(resolveAppOrigin("[::1]:3100", dev), "http://[::1]:3100");
  assert.equal(resolveAppOrigin("192.168.1.20:3100", dev), "http://192.168.1.20:3100");
  assert.equal(resolveAppOrigin("10.0.0.5", dev), "http://10.0.0.5");
  assert.equal(resolveAppOrigin("172.20.1.1:3100", dev), "http://172.20.1.1:3100");
  for (const bad of ["evil.example", "evil.example:3100", "8.8.8.8", "172.32.0.1", "localhost@evil.example", "evil.example/localhost", "localhost.evil.example", "", null]) assert.equal(resolveAppOrigin(bad, dev), null, String(bad));
  assert.equal(isLocalHostname("fd12::1"), true);
  assert.equal(isLocalHostname("2001:db8::1"), false);
});
