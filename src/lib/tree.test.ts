import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTrees, isSelfOrDescendant, movePageRows, type PageNode } from "./tree";

const p = (id: string, parentId: string | null, position: string, teamspaceId: string | null = "t1"): PageNode => ({ id, parentId, teamspaceId, title: id, iconEmoji: null, position });

test("buildTrees nests children in byte order and separates homes", () => {
  const trees = buildTrees([p("b", null, "a1"), p("a", null, "a0"), p("c", "a", "Zz"), p("d", "a", "a0"), p("m", null, "a0", null), p("o", "gone", "a2")]);
  assert.deepEqual(trees.get("ts:t1")!.map((n) => n.id), ["a", "b", "o"]);
  assert.deepEqual(trees.get("ts:t1")![0].children.map((n) => n.id), ["c", "d"]); // "Z" < "a" in byte order
  assert.deepEqual(trees.get("mine")!.map((n) => n.id), ["m"]);
});

test("isSelfOrDescendant blocks moving a page into itself or its subtree", () => {
  const parents = new Map<string, string | null>([["a", null], ["b", "a"], ["c", "b"], ["x", null]]);
  assert.equal(isSelfOrDescendant(parents, "a", "a"), true);
  assert.equal(isSelfOrDescendant(parents, "a", "c"), true);
  assert.equal(isSelfOrDescendant(parents, "b", "x"), false);
  assert.equal(isSelfOrDescendant(parents, "c", null), false);
});

test("movePageRows: between two siblings, last under a new parent, to another home, missing page", () => {
  const rows = [p("a", null, "a0"), p("b", null, "a1"), p("c", null, "a2"), p("k", "a", "a0")];
  const order = (rs: PageNode[], parent: string | null) => buildTrees(rs).get("ts:t1")!.flatMap((n) => (parent ? (n.id === parent ? n.children : []) : [n])).map((n) => n.id);
  assert.deepEqual(order(movePageRows(rows, { pageId: "c", parentId: null, teamspaceId: "t1", beforeId: "a", afterId: "b" }), null), ["a", "c", "b"]);
  assert.deepEqual(order(movePageRows(rows, { pageId: "a", parentId: null, teamspaceId: "t1", beforeId: "c", afterId: null }), null), ["b", "c", "a"]);
  assert.deepEqual(order(movePageRows(rows, { pageId: "b", parentId: "a", teamspaceId: "t1" }), "a"), ["k", "b"]);
  const mine = movePageRows(rows, { pageId: "b", parentId: null, teamspaceId: null });
  assert.deepEqual(buildTrees(mine).get("mine")!.map((n) => n.id), ["b"]);
  assert.equal(movePageRows(rows, { pageId: "zz", parentId: null, teamspaceId: "t1" }), rows);
});
