import assert from "node:assert/strict";
import { test } from "node:test";
import { billingSchema, canManageOrg, orgDetailsSchema, orgMemberError, readBilling, readOrg } from "./org";

test("only owners and admins manage the organisation", () => {
  assert.equal(canManageOrg("owner"), true);
  assert.equal(canManageOrg("admin"), true);
  assert.equal(canManageOrg("member"), false);
  assert.equal(canManageOrg("guest"), false);
  assert.equal(canManageOrg(undefined), false);
});

test("member changes: last owner stays, admins can't touch owners, nobody removes themselves", () => {
  const base = { self: false, owners: 2 } as const;
  assert.match(orgMemberError({ ...base, actor: "member", target: "guest", change: "admin" })!, /owners and admins/);
  assert.equal(orgMemberError({ ...base, actor: "admin", target: "member", change: "admin" }), null);
  assert.match(orgMemberError({ ...base, actor: "admin", target: "member", change: "owner" })!, /Only owners/);
  assert.match(orgMemberError({ ...base, actor: "admin", target: "owner", change: "deactivate" })!, /Only owners/);
  assert.equal(orgMemberError({ ...base, actor: "owner", target: "owner", change: "admin" }), null);
  assert.match(orgMemberError({ actor: "owner", target: "owner", change: "member", self: true, owners: 1 })!, /at least one owner/);
  assert.match(orgMemberError({ actor: "owner", target: "owner", change: "remove", self: false, owners: 1 })!, /at least one owner/);
  assert.match(orgMemberError({ ...base, actor: "owner", target: "owner", change: "remove", self: true })!, /yourself/);
  assert.equal(orgMemberError({ ...base, actor: "admin", target: "member", change: "activate" }), null);
});

test("organisation details: blanks drop, bad values are refused, stored junk reads as empty", () => {
  const ok = orgDetailsSchema.parse({ legalName: "  Polarein Enterprises Pvt Ltd ", website: "", taxId: "29ABCDE1234F1Z5", foundedYear: 2019, workingDays: ["mon", "fri"], workStart: "09:30", workEnd: "18:30" });
  assert.equal(ok.legalName, "Polarein Enterprises Pvt Ltd");
  assert.equal(ok.website, undefined);
  assert.equal(orgDetailsSchema.safeParse({ website: "example" }).success, false);
  assert.equal(orgDetailsSchema.safeParse({ email: "nope" }).success, false);
  assert.equal(orgDetailsSchema.safeParse({ workStart: "18:00", workEnd: "09:00" }).success, false);
  assert.equal(orgDetailsSchema.safeParse({ logoUrl: "https://evil.example/x.png" }).success, false);
  assert.equal(orgDetailsSchema.safeParse({ unknown: 1 }).success, false);
  assert.deepEqual(readOrg({ org: { website: 42 } }), {});
  assert.deepEqual(readOrg(null), {});
  assert.equal(readBilling({ "org.billing": billingSchema.parse({ name: "Polarein", email: "billing@example.com" }) }).name, "Polarein");
});
