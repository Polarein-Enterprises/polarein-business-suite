import assert from "node:assert/strict";
import { test } from "node:test";
import { canSeeOrgSection, ORG_SECTIONS, searchSettings, settingsTitle } from "./settings-nav";

test("guests see no organisation page; members see the read-only ones; owners and admins see all", () => {
  for (const [slug] of ORG_SECTIONS) {
    assert.equal(canSeeOrgSection("guest", slug), false, slug);
    assert.equal(canSeeOrgSection("owner", slug), true, slug);
    assert.equal(canSeeOrgSection("admin", slug), slug !== "data", slug); // 7.8: the full export is for owners
  }
  const member = ORG_SECTIONS.filter(([s]) => canSeeOrgSection("member", s)).map(([s]) => s);
  assert.deepEqual(member, ["general", "company", "people", "teamspaces", "meetings"]);
  assert.equal(canSeeOrgSection("owner", "nope"), false);
});

test("search finds pages and settings this role may see", () => {
  assert.ok(searchSettings("security", "owner").some((h) => h.href === "/settings/organisation/security"));
  assert.equal(searchSettings("security", "member").length, 0);
  assert.ok(searchSettings("theme", "member").every((h) => !h.href.includes("defaults")));
  assert.ok(searchSettings("theme", "admin").some((h) => h.href === "/settings/organisation/defaults"));
});

test("settings titles", () => {
  assert.equal(settingsTitle("/settings"), "Account details");
  assert.equal(settingsTitle("/settings/notifications"), "Notifications");
  assert.equal(settingsTitle("/settings/organisation/company"), "Company details");
  assert.equal(settingsTitle("/settings/voice"), "Voice profile");
  assert.equal(settingsTitle("/settings/organisation/meetings"), "Meetings");
  assert.equal(searchSettings("voice", "guest").length, 0);
});

test("7.8 GP-10: keywords find a page; General's words only for those who see those settings", () => {
  const pages = (q: string, role: "owner" | "admin" | "member") => searchSettings(q, role).map((h) => h.href);
  assert.ok(pages("zone", "member").includes("/settings/preferences"));
  assert.ok(pages("welcome", "member").includes("/settings/preferences"));
  assert.ok(pages("trash", "owner").includes("/settings/organisation/general"));
  assert.deepEqual(pages("trash", "member"), []);
  assert.ok(pages("api and", "admin").includes("/settings/organisation/api"));
  assert.deepEqual(pages("export", "admin").includes("/settings/organisation/data"), false);
  assert.ok(pages("export", "owner").includes("/settings/organisation/data"));
});

test("the meeting notes' settings are found on Settings ▸ Meetings, and not by guests, who have no such page", () => {
  for (const q of ["notes font", "export the transcript"]) {
    assert.deepEqual(searchSettings(q, "member").map((h) => h.href), ["/settings/organisation/meetings"], q);
    assert.deepEqual(searchSettings(q, "guest"), [], q);
  }
});
