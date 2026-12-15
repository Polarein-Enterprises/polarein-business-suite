import assert from "node:assert/strict";
import { test } from "node:test";
import { canSeeOrgSection, ORG_SECTIONS, settingsTitle } from "./settings-nav";

test("guests see no organisation page; members see the read-only ones; owners and admins see all", () => {
  for (const [slug] of ORG_SECTIONS) {
    assert.equal(canSeeOrgSection("guest", slug), false, slug);
    assert.equal(canSeeOrgSection("owner", slug), true, slug);
    assert.equal(canSeeOrgSection("admin", slug), true, slug);
  }
  const member = ORG_SECTIONS.filter(([s]) => canSeeOrgSection("member", s)).map(([s]) => s);
  assert.deepEqual(member, ["general", "company", "people", "teamspaces"]);
  assert.equal(canSeeOrgSection("owner", "nope"), false);
});

test("settings titles", () => {
  assert.equal(settingsTitle("/settings"), "My account");
  assert.equal(settingsTitle("/settings/notifications"), "Notifications");
  assert.equal(settingsTitle("/settings/organisation/company"), "Company details");
});
