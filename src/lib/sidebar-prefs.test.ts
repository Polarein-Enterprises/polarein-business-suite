import assert from "node:assert/strict";
import { test } from "node:test";
import { openedId, pushRecent, readRecent, readSections, RECENT_MAX, SECTIONS } from "./sidebar-prefs";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("recent: newest first, no repeats, capped; junk dropped", () => {
  assert.deepEqual(pushRecent([id(1), id(2), id(3)], id(2)), [id(2), id(1), id(3)]);
  const full = Array.from({ length: RECENT_MAX }, (_, i) => id(i));
  assert.equal(pushRecent(full, id(99)).length, RECENT_MAX);
  assert.equal(pushRecent(full, id(99))[0], id(99));
  assert.deepEqual(readRecent([id(1), "x", id(1), 3]), [id(1)]);
  assert.deepEqual(readRecent("nope"), []);
});

test("sections: default order, unknown ids dropped, missing ones appended", () => {
  assert.deepEqual(readSections(undefined), { order: SECTIONS.map(([s]) => s), hidden: [] });
  assert.deepEqual(readSections({ order: ["private", "bogus", "recent"], hidden: ["shared", "x"] }), { order: ["private", "recent", "favorites", "teamspaces", "shared"], hidden: ["shared"] });
});

test("openedId: pages and meetings only", () => {
  assert.equal(openedId(`/p/${id(5)}`), id(5));
  assert.equal(openedId(`/meetings/${id(5)}/x`), id(5));
  assert.equal(openedId("/meetings"), null);
  assert.equal(openedId(`/t/${id(5)}`), null);
});
