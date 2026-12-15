import assert from "node:assert/strict";
import { test } from "node:test";
import { canEdit, memberChangeError, removeMemberError } from "./teamspace-roles";

test("only owners change roles", () => {
  assert.equal(memberChangeError({ actor: "owner", target: "member", self: false, role: "viewer", ownerCount: 1 }), null);
  for (const actor of ["member", "viewer", "guest"] as const) assert.match(memberChangeError({ actor, target: "member", self: false, role: "viewer", ownerCount: 1 })!, /Only owners/);
  // Setting the role it already has is not a change.
  assert.equal(memberChangeError({ actor: "member", target: "member", self: false, role: "member", ownerCount: 1 }), null);
});

test("the last owner can't be demoted, another owner can", () => {
  assert.match(memberChangeError({ actor: "owner", target: "owner", self: true, role: "member", ownerCount: 1 })!, /at least one owner/);
  assert.equal(memberChangeError({ actor: "owner", target: "owner", self: false, role: "viewer", ownerCount: 2 }), null);
});

test("project titles: editors set anyone's, viewers only their own", () => {
  assert.equal(memberChangeError({ actor: "member", target: "owner", self: false, title: true, ownerCount: 1 }), null);
  assert.match(memberChangeError({ actor: "viewer", target: "member", self: false, title: true, ownerCount: 1 })!, /Viewers/);
  assert.equal(memberChangeError({ actor: "viewer", target: "viewer", self: true, title: true, ownerCount: 1 }), null);
  assert.match(memberChangeError({ actor: null, target: "member", self: false, title: true, ownerCount: 1 })!, /not in this teamspace/);
});

test("removal: last owner stays, only owners remove others, anyone may leave", () => {
  assert.match(removeMemberError({ actor: "owner", target: "owner", self: true, ownerCount: 1 })!, /at least one owner/);
  assert.match(removeMemberError({ actor: "member", target: "owner", self: false, ownerCount: 2 })!, /Only teamspace owners/);
  assert.match(removeMemberError({ actor: "member", target: "member", self: false, ownerCount: 1 })!, /Only teamspace owners/);
  assert.equal(removeMemberError({ actor: "owner", target: "owner", self: false, ownerCount: 2 }), null);
  assert.equal(removeMemberError({ actor: "owner", target: "member", self: false, ownerCount: 1 }), null);
  assert.equal(removeMemberError({ actor: "viewer", target: "viewer", self: true, ownerCount: 1 }), null);
  assert.match(removeMemberError({ actor: "viewer", target: "member", self: false, ownerCount: 1 })!, /Only teamspace owners/);
});

test("viewers can't edit", () => {
  assert.equal(canEdit("viewer"), false);
  assert.equal(canEdit(null), false);
  assert.equal(canEdit("guest"), true);
});
