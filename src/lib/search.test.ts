import assert from "node:assert/strict";
import { test } from "node:test";
import { effectiveAccess, type ChainNode, type Level } from "./access";
import { pickHits, type SearchRow } from "./search";

/*
 * A teamspace with "Team Salaries", a restricted table shared only with its creator (D8), and a page under it.
 * Levels come from the real access rules, as pageLevels computes them for the sidebar and for search.
 */
const row = (id: string, parentId: string | null, title: string, hit = true, kind = "page"): SearchRow => ({ id, parentId, title, iconEmoji: null, kind, lastEditedAt: new Date(2026, 11, Number(id.length)), hit });
const rows = [row("sal", null, "Team Salaries", true, "database"), row("sal-notes", "sal", "Salary notes"), row("sales", null, "Sales plan")];
const restricted: Record<string, boolean> = { sal: true };

function levelsFor(user: string, base: Level | null, keepsBase = false) {
  const shares: Record<string, ChainNode["shares"]> = { sal: [{ principal: "user:creator", level: "full" }] };
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Map<string, Level | null>();
  for (const r of rows) {
    const chain: ChainNode[] = [];
    for (let c: SearchRow | undefined = r; c; c = c.parentId ? byId.get(c.parentId) : undefined)
      chain.push({ id: c.id, restricted: Boolean(restricted[c.id]), isRow: false, shares: (shares[c.id] ?? []).filter((s) => s.principal === `user:${user}`) });
    out.set(r.id, effectiveAccess({ chain, base, keepsBase }).level);
  }
  return out;
}

test("search never returns a page the person can't open", () => {
  const member = pickHits(rows, levelsFor("member", "edit"));
  assert.deepEqual(member.map((h) => h.title), ["Sales plan"], "a teamspace member (View as) sees neither the restricted table nor what's under it");
  const creator = pickHits(rows, levelsFor("creator", "edit"));
  assert.deepEqual(new Set(creator.map((h) => h.title)), new Set(["Team Salaries", "Salary notes", "Sales plan"]));
  assert.equal(creator.find((h) => h.id === "sal-notes")?.parent, "Team Salaries");
  assert.equal(pickHits(rows, levelsFor("owner", "full", true)).length, 3, "teamspace owners keep full access (access.ts)");
});

test("a parent the person can't open is never named, and ancestors that only came along aren't hits", () => {
  const levels = new Map<string, Level | null>([["sal", null], ["sal-notes", "view"]]);
  const hits = pickHits([row("sal", null, "Team Salaries", false, "database"), row("sal-notes", "sal", "Salary notes")], levels);
  assert.deepEqual(hits, [{ id: "sal-notes", title: "Salary notes", iconEmoji: null, kind: "page", parent: null }]);
});

test("recent first, capped", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ...row(`p${i}`, null, `Page ${i}`), lastEditedAt: new Date(2026, 0, i + 1) }));
  const hits = pickHits(many, new Map(many.map((r) => [r.id, "edit" as Level])));
  assert.equal(hits.length, 20);
  assert.equal(hits[0].title, "Page 29");
});
