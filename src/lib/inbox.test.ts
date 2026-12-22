import assert from "node:assert/strict";
import { test } from "node:test";
import { dayGroups, inboxHref, inboxSentence, inTab } from "./inbox";

test("day groups follow calendar days in the given zone", () => {
  const now = new Date("2026-12-15T10:00:00+05:30");
  const at = (iso: string) => ({ createdAt: new Date(iso).toISOString() });
  const g = dayGroups([at("2026-12-15T00:10:00+05:30"), at("2026-12-14T23:50:00+05:30"), at("2026-12-10T12:00:00+05:30"), at("2026-12-01T12:00:00+05:30")], "Asia/Kolkata", now);
  assert.deepEqual(g.map((x) => [x.label, x.items.length]), [["Today", 1], ["Yesterday", 1], ["Last 7 days", 1], ["Older", 1]]);
  // 9 am in Kolkata is today there and still yesterday evening in New York.
  const evening = new Date("2026-12-15T20:00:00+05:30");
  assert.equal(dayGroups([at("2026-12-15T09:00:00+05:30")], "Asia/Kolkata", evening)[0].label, "Today");
  assert.equal(dayGroups([at("2026-12-15T09:00:00+05:30")], "America/New_York", evening)[0].label, "Yesterday");
});

test("tabs, links and sentences", () => {
  const n = { kind: "comment_mention", readAt: null, archivedAt: null };
  assert.ok(inTab(n, "all") && inTab(n, "unread") && inTab(n, "mentions") && !inTab(n, "sent") && !inTab(n, "archived"));
  assert.ok(!inTab({ ...n, archivedAt: "x" }, "unread") && inTab({ ...n, archivedAt: "x" }, "archived"));
  const base = { pageId: "p", pageTitle: "Plan", actorName: "Ann" };
  assert.equal(inboxHref({ ...base, kind: "mention", detail: { blockId: "b1" } }), "/p/p#b1");
  assert.equal(inboxHref({ ...base, kind: "meeting" }), "/meetings/p");
  assert.deepEqual(inboxSentence({ ...base, kind: "sent_to_you", detail: { label: "the row ‘Task’" } }), { actor: "Ann", verb: "sent you the row", page: true });
  assert.deepEqual(inboxSentence({ ...base, actorName: null, kind: "sent_to_you", detail: { label: "Form submission on ‘Bugs’" } }), { actor: null, verb: "Form submission on ‘Bugs’:", page: true });
  assert.deepEqual(inboxSentence({ ...base, kind: "reminder" }), { actor: null, verb: "Reminder on", page: true });
  assert.deepEqual(inboxSentence({ ...base, kind: "drive_move_failed", detail: { subject: "Copy failed" } }), { actor: null, verb: "Copy failed", page: false });
});
