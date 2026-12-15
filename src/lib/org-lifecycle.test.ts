import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteNameMatches, deletesOn, LAST_OWNER_HINT, leaveError, transferError } from "./org-lifecycle";

test("leave: everyone but the last active owner", () => {
  assert.equal(leaveError({ role: "owner", activeOwners: 1 }), LAST_OWNER_HINT);
  assert.equal(leaveError({ role: "owner", activeOwners: 2 }), null);
  for (const role of ["admin", "member", "guest"] as const) assert.equal(leaveError({ role, activeOwners: 1 }), null);
});

test("transfer: owners only, to an active member or admin", () => {
  const t = (role: "owner" | "admin" | "member" | "guest", active = true, removed = false) => ({ role, active, removed });
  assert.equal(transferError({ actor: "owner", self: false, target: t("member") }), null);
  assert.equal(transferError({ actor: "owner", self: false, target: t("admin") }), null);
  assert.match(transferError({ actor: "admin", self: false, target: t("member") })!, /owners/);
  assert.ok(transferError({ actor: "owner", self: false, target: t("guest") }));
  assert.ok(transferError({ actor: "owner", self: false, target: t("owner") }));
  assert.ok(transferError({ actor: "owner", self: false, target: t("member", false) }));
  assert.ok(transferError({ actor: "owner", self: false, target: t("member", false, true) }));
  assert.ok(transferError({ actor: "owner", self: false, target: null }));
  assert.ok(transferError({ actor: "owner", self: true, target: t("owner") }));
});

test("delete: the typed name matches exactly after trimming", () => {
  assert.equal(deleteNameMatches("  Polarein  ", "Polarein"), true);
  assert.equal(deleteNameMatches("polarein", "Polarein"), false);
  assert.equal(deleteNameMatches("Polare", "Polarein"), false);
  assert.equal(deleteNameMatches("", " "), false);
});

test("delete: the purge date is 7 days on, en-IN", () => {
  assert.equal(deletesOn(new Date("2026-12-15T10:00:00Z")), "22 December 2026");
  // 20:00 UTC is already the next day in India.
  assert.equal(deletesOn("2026-12-15T20:00:00Z"), "23 December 2026");
});
