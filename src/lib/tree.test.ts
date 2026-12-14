import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTrees, isSelfOrDescendant, type PageNode } from "./tree";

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
