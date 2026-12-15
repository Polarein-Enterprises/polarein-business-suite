import assert from "node:assert/strict";
import { test } from "node:test";
import { atLeast, canManageTeamspace, effectiveAccess, roleLevel, seesTeamspace, type ChainNode, type Level } from "./access";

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
