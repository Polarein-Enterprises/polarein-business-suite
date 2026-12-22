import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pickTip, TIPS, TOUR } from "./marks";

test("one tip: the first not dismissed whose mark is on the screen", () => {
  const on = (...marks: string[]) => (m: string) => (marks.includes(m) ? m : null);
  assert.equal(pickTip([], on()), null);
  assert.deepEqual(pickTip([], on("search", "inbox")), { id: "search_everything", el: "search" });
  assert.deepEqual(pickTip(["search_everything"], on("search", "inbox")), { id: "inbox_mentions", el: "inbox" });
  assert.equal(pickTip(TIPS.map((t) => t.id), on("search")), null);
});

test("every tip and tour card has its sentence, and tip ids pass dismissTip's rule", () => {
  const m = JSON.parse(readFileSync("messages/en/welcome.json", "utf8"));
  for (const t of TIPS) assert.ok(/^[a-z0-9_]{1,60}$/.test(t.id) && m.tips[t.id], t.id);
  for (const c of TOUR) assert.ok(m.tour[c.id]?.title && m.tour[c.id]?.body, c.id);
});
