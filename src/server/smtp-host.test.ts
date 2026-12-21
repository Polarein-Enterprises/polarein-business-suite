import assert from "node:assert/strict";
import { test } from "node:test";
import { smtpTargetError } from "./smtp-host";

test("public hosts on mail ports pass", () => {
  for (const [h, p] of [["smtp.gmail.com", 587], ["mail.example.org", 465], ["smtp.example.com.", 25], ["8.8.8.8", 2525]] as const) assert.equal(smtpTargetError(h, p), null, h);
});

test("private addresses and internal names are refused", () => {
  for (const h of ["127.0.0.1", "10.0.0.5", "192.168.1.2", "169.254.169.254", "[::1]", "::1", "localhost", "db", "host.docker.internal", "redis.local", "x.localhost", "LOCALHOST"]) assert.ok(smtpTargetError(h, 587), h);
});

test("only mail ports", () => {
  for (const p of [22, 80, 5432, 6379, 6000, 8080]) assert.ok(smtpTargetError("smtp.example.com", p), String(p));
});
