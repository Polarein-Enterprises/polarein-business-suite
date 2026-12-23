import assert from "node:assert/strict";
import { test } from "node:test";
import { canCreateOrganisation, canCreateTeamspace, canExport, canInvite, readSecurity, SECURITY_DEFAULTS, securitySchema } from "./org-security";

test("defaults: admins invite, everyone but guests creates teamspaces, guests, links, forms and export allowed", () => {
  assert.deepEqual(SECURITY_DEFAULTS, { invite: "admins", createTeamspaces: "members", createOrganisations: "admins", allowGuests: true, publicLinks: true, publicForms: true, pageExport: true, clientMaxLevel: "comment", membersShareWithClients: true, memberIdleDays: 14, memberMaxDays: 90, clientIdleDays: 7, clientMaxDays: 30 });
  assert.deepEqual(readSecurity(null), SECURITY_DEFAULTS);
  assert.deepEqual(readSecurity({ other: 1 }), SECURITY_DEFAULTS);
});

test("readSecurity keeps saved values and falls back to the defaults on a broken value", () => {
  assert.equal(readSecurity({ "org.security": { publicLinks: false } }).publicLinks, false);
  assert.equal(readSecurity({ "org.security": { publicLinks: false } }).publicForms, true);
  assert.deepEqual(readSecurity({ "org.security": { publicLinks: "no" } }), SECURITY_DEFAULTS);
  assert.deepEqual(readSecurity({ "org.security": "junk" }), SECURITY_DEFAULTS);
});

test("the schema refuses unknown keys and wrong types (what saveSecurity validates)", () => {
  assert.equal(securitySchema.safeParse({ ...SECURITY_DEFAULTS, sso: true }).success, false);
  assert.equal(securitySchema.safeParse({ ...SECURITY_DEFAULTS, invite: "guests" }).success, false);
  assert.equal(securitySchema.safeParse({ ...SECURITY_DEFAULTS, pageExport: "yes" }).success, false);
});

test("who can invite and create teamspaces: guests never, members per the setting", () => {
  const admins = { ...SECURITY_DEFAULTS, invite: "admins", createTeamspaces: "admins" } as const;
  const members = { ...SECURITY_DEFAULTS, invite: "members", createTeamspaces: "members" } as const;
  for (const [s, member] of [[admins, false], [members, true]] as const) {
    assert.equal(canInvite(s, "owner"), true);
    assert.equal(canInvite(s, "admin"), true);
    assert.equal(canInvite(s, "member"), member);
    assert.equal(canInvite(s, "guest"), false);
    assert.equal(canCreateTeamspace(s, "member"), member);
    assert.equal(canCreateTeamspace(s, "guest"), false);
  }
});

test("export off: only owners and admins export", () => {
  const off = { ...SECURITY_DEFAULTS, pageExport: false };
  assert.deepEqual((["owner", "admin", "member", "guest"] as const).map((r) => canExport(off, r)), [true, true, false, false]);
  assert.deepEqual((["owner", "admin", "member", "guest"] as const).map((r) => canExport(SECURITY_DEFAULTS, r)), [true, true, true, true]);
});

test("who can create organisations: default owners and admins; guests never; the schema refuses other values", () => {
  assert.equal(SECURITY_DEFAULTS.createOrganisations, "admins");
  assert.equal(readSecurity({ "org.security": { publicLinks: false } }).createOrganisations, "admins", "an existing organisation without a value gets the default");
  const roles = ["owner", "admin", "member", "guest"] as const;
  const for_ = (createOrganisations: "owners" | "admins" | "members") => roles.map((r) => canCreateOrganisation({ createOrganisations }, r));
  assert.deepEqual(for_("owners"), [true, false, false, false]);
  assert.deepEqual(for_("admins"), [true, true, false, false]);
  assert.deepEqual(for_("members"), [true, true, true, false]);
  assert.equal(securitySchema.safeParse({ ...SECURITY_DEFAULTS, createOrganisations: "everyone" }).success, false);
});
