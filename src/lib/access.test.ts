import assert from "node:assert/strict";
import { test } from "node:test";
import { atLeast, canManageTeamspace, clientLevel, isClient, effectiveAccess, roleLevel, seesTeamspace, type ChainNode, type Level } from "./access";

test("guests see only teamspaces they're in; others also see open ones", () => {
  assert.equal(seesTeamspace("guest", { isMember: false, visibility: "open" }), false);
  assert.equal(seesTeamspace("guest", { isMember: true, visibility: "private" }), true);
  assert.equal(seesTeamspace("member", { isMember: false, visibility: "open" }), true);
  assert.equal(seesTeamspace("member", { isMember: false, visibility: "closed" }), false);
});

test("teamspace owners and organisation owners/admins manage a teamspace; members and guests don't", () => {
  assert.equal(canManageTeamspace("member", "owner"), true);
  assert.equal(canManageTeamspace("admin", null), true);
  assert.equal(canManageTeamspace("owner", "member"), true);
  for (const r of ["member", "viewer", "guest", null] as const) assert.equal(canManageTeamspace("member", r), false);
  assert.equal(canManageTeamspace("guest", "member"), false);
});

const node = (id: string, shares: [string, Level][] = [], o: Partial<ChainNode> = {}): ChainNode => ({ id, restricted: false, isRow: false, shares: shares.map(([principal, level]) => ({ principal, level })), ...o });
const access = (chain: ChainNode[], base: Level | null = null, keepsBase = false) => effectiveAccess({ chain, base, keepsBase });

test("teamspace roles map to levels; guests get nothing from the role", () => {
  assert.equal(roleLevel("owner"), "full");
  assert.equal(roleLevel("member"), "edit");
  assert.equal(roleLevel("viewer"), "view");
  assert.equal(roleLevel("guest"), null);
  assert.equal(access([node("p")], roleLevel("guest")).level, null);
  assert.equal(access([node("p")], "edit").source, "teamspace");
});

test("the highest of role, inherited and direct shares wins", () => {
  assert.deepEqual(access([node("p", [["user:u", "comment"]])], "view"), { level: "comment", source: "direct", fromPageId: "p" });
  assert.equal(access([node("p", [["user:u", "view"]])], "edit").level, "edit");
  const r = access([node("child"), node("parent", [["user:u", "edit"]])]);
  assert.deepEqual(r, { level: "edit", source: "inherited", fromPageId: "parent" });
});

test("subpages inherit, and the closest share overrides a parent's for the same principal", () => {
  assert.equal(access([node("c", [["user:u", "view"]]), node("p", [["user:u", "full"]])]).level, "view");
  assert.equal(access([node("c", [["user:u", "full"]]), node("p", [["user:u", "view"]])]).level, "full");
  // Different principals don't override each other: the person keeps the higher one.
  assert.equal(access([node("c", [["user:u", "view"]]), node("p", [["ts:t", "edit"]])]).level, "edit");
});

test("stop inheriting cuts parent shares and the teamspace role, but not teamspace owners", () => {
  const chain = [node("c", [], { restricted: true }), node("p", [["user:u", "edit"]])];
  assert.equal(access(chain, "edit").level, null);
  assert.equal(access(chain, "full", true).level, "full");
  assert.equal(access([node("c", [["user:u", "comment"]], { restricted: true }), node("p", [["user:u", "edit"]])]).level, "comment");
  // A restricted ancestor cuts for everything below it too.
  assert.equal(access([node("g"), node("c", [], { restricted: true }), node("p", [["user:u", "edit"]])], "edit").level, null);
});

test("a row follows its table and can only add people, never fewer", () => {
  const table = node("table", [["user:u", "edit"]]);
  assert.equal(access([node("row"), table]).level, "edit");
  assert.equal(access([node("row", [["user:u", "view"]], { isRow: true }), table]).level, "edit", "a lower row share doesn't lower it");
  assert.equal(access([node("row", [["user:u", "full"]], { isRow: true }), table]).level, "full");
  assert.equal(access([node("row", [["user:x", "view"]], { isRow: true }), table]).level, "edit");
  assert.equal(access([node("row", [], { isRow: true, restricted: true }), table], "edit").level, "edit", "rows can't stop inheriting");
});

test("atLeast orders the levels", () => {
  assert.ok(atLeast("full", "edit") && atLeast("comment", "view") && !atLeast("view", "comment") && !atLeast(null, "view"));
});

/* 7.1 Google-style sharing */
import { canDownload, canExpire, canShare, expiryFor, isLive, LINK_LEVELS, ROLE_LABEL } from "./access";

test("Google role names; links can be Viewer, Commenter or Editor", () => {
  assert.deepEqual([ROLE_LABEL.view, ROLE_LABEL.comment, ROLE_LABEL.edit], ["Viewer", "Commenter", "Editor"]);
  assert.deepEqual([...LINK_LEVELS], ["view", "comment", "edit"]);
});

test("who may share: Full access always, Editors only when the page allows it, never Commenters or Viewers", () => {
  assert.equal(canShare("full", false), true);
  assert.equal(canShare("edit", false), false);
  assert.equal(canShare("edit", true), true);
  assert.equal(canShare("comment", true), false);
  assert.equal(canShare(null, true), false);
});

test("who may download, print and copy: Editors always, Viewers and Commenters while the page allows it, nobody without access", () => {
  assert.equal(canDownload("edit", false), true);
  assert.equal(canDownload("view", false), false);
  assert.equal(canDownload("comment", false), false);
  assert.equal(canDownload("view", true), true);
  assert.equal(canDownload(null, true), false);
});

test("only Viewer and Commenter shares can end; an ended share isn't live", () => {
  assert.deepEqual((["view", "comment", "edit", "full"] as const).map(canExpire), [true, true, false, false]);
  assert.equal(isLive({ expiresAt: null }), true);
  assert.equal(isLive({ expiresAt: new Date(Date.now() + 1000) }), true);
  assert.equal(isLive({ expiresAt: new Date(Date.now() - 1000) }), false);
  assert.equal(expiryFor(null, "UTC"), null);
  assert.equal(expiryFor("2030-05-06", "UTC")!.toISOString(), "2030-05-06T23:59:59.000Z");
});

test("a workspace-wide share is one more principal: it adds to what a person has, a closer share on a subpage replaces it", () => {
  const ws = (l: Level) => node("p", [["ws", l]]);
  assert.equal(effectiveAccess({ chain: [ws("comment")], base: null, keepsBase: false }).level, "comment");
  assert.equal(effectiveAccess({ chain: [ws("comment")], base: "view", keepsBase: false }).level, "comment");
  assert.equal(effectiveAccess({ chain: [node("child", [["ws", "view"]]), ws("edit")], base: null, keepsBase: false }).level, "view");
  assert.equal(effectiveAccess({ chain: [node("p", [["ws", "edit"]], { restricted: true })], base: "edit", keepsBase: false }).level, "edit");
});

test("a client is any guest, company or not (Aman 22 Dec); nobody else is", () => {
  assert.equal(isClient({ role: "guest", clientCompanyId: "c1" }), true);
  assert.equal(isClient({ role: "guest", clientCompanyId: null }), true);
  assert.equal(isClient({ role: "guest" }), true);
  assert.equal(isClient({ role: "member", clientCompanyId: "c1" }), false);
});

test("a client's level is the share's level, never above Comment or the client maximum", () => {
  assert.equal(clientLevel(null, "comment"), null);
  assert.equal(clientLevel("full", "edit"), "comment");
  assert.equal(clientLevel("edit", "comment"), "comment");
  assert.equal(clientLevel("comment", "edit"), "comment");
  assert.equal(clientLevel("view", "comment"), "view");
  assert.equal(clientLevel("comment", "view"), "view");
});

test("a team principal is a grant like any other", () => {
  const chain: ChainNode[] = [node("p"), node("root", [["team:t1", "comment"]])];
  assert.deepEqual(access(chain), { level: "comment", source: "inherited", fromPageId: "root" });
});
