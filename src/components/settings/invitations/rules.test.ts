import assert from "node:assert/strict";
import { test } from "node:test";
import { matches, rowActions } from "./rules";

test("row buttons follow the state, and an owner's invitation is for owners only", () => {
  assert.deepEqual(rowActions({ state: "pending", role: "member" }, "admin"), ["edit", "resend", "copy", "cancel"]);
  assert.deepEqual(rowActions({ state: "expired", role: "guest" }, "admin"), ["resend", "again"]);
  assert.deepEqual(rowActions({ state: "revoked", role: "admin" }, "admin"), ["again"]);
  assert.deepEqual(rowActions({ state: "accepted", role: "member" }, "owner"), []);
  assert.deepEqual(rowActions({ state: "pending", role: "owner" }, "admin"), []);
  assert.equal(rowActions({ state: "pending", role: "owner" }, "owner").length, 4);
});

test("search matches email, name, sender and teamspace", () => {
  const row = { email: "a@x.com", name: null, invitedBy: "Priya", teamspaces: [{ name: "Design" }] };
  assert.ok(matches(row, " PRI ") && matches(row, "desi") && matches(row, "") && !matches(row, "zzz"));
});
