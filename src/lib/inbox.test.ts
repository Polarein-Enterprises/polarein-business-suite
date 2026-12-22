import assert from "node:assert/strict";
import { test } from "node:test";
import { dayGroups, inboxHref, inboxSentence, inTab } from "./inbox";
import { translator } from "../i18n/translator";
import type { Words } from "./notify/sentences";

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

test("7.6 notices: teamspace requests and client invitations carry their own sentence and an in-app link only", () => {
  const base = { pageId: "p", pageTitle: "Plan", actorName: "Ann" };
  const t = { ...base, kind: "teamspace_request", detail: { subject: "Ann is asking to join the teamspace Ops", href: "/t/abc" } };
  assert.deepEqual(inboxSentence(t), { actor: null, verb: "Ann is asking to join the teamspace Ops", page: false });
  assert.equal(inboxHref(t), "/t/abc");
  assert.equal(inboxHref({ ...t, detail: { href: "https://evil.example/t/abc" } }), "/p/p");
  assert.equal(inboxHref({ ...base, kind: "client_invited", detail: { href: "/p/xyz" } }), "/p/xyz");
  assert.equal(inboxHref({ ...base, kind: "client_invited", detail: { href: "//evil.example" } }), "/p/p");
  assert.equal(inboxHref({ ...base, kind: "mention", detail: { href: "/t/abc" } }), "/p/p");
});

test("7.7 rows: a stored event gives the fixed sentence (folded counts too); old rows and category tabs", () => {
  const base = { kind: "assignment", pageId: "p", pageTitle: "Plan", actorName: "Ann" };
  assert.deepEqual(inboxSentence({ ...base, params: { event: "row.person_added", title: "Plan" }, groupCount: 12 }), { actor: "Ann", verb: "assigned you 12 tasks", page: false });
  assert.deepEqual(inboxSentence({ ...base, kind: "review", params: { event: "review.requested", title: "Plan" } }), { actor: "Ann", verb: "asked you to review Plan", page: false });
  assert.deepEqual(inboxSentence({ ...base, kind: "mention" }), { actor: "Ann", verb: "mentioned you in", page: true }, "no event: the old sentence");
  const row = { readAt: null, archivedAt: null };
  assert.ok(inTab({ kind: "assignment", ...row }, "assignment") && !inTab({ kind: "assignment", ...row }, "review"));
  assert.ok(inTab({ kind: "reminder", ...row }, "other") && inTab({ kind: "sent_to_you", ...row }, "other") && !inTab({ kind: "mention", ...row }, "other"));
  assert.ok(!inTab({ kind: "comment", readAt: null, archivedAt: "x" }, "comment"));
});

test("7.8: the reader's words give the same English as no words at all", () => {
  const t = translator("en", "events") as unknown as Words;
  const base = { pageId: "p", pageTitle: "Plan", actorName: "Ann" };
  const notes = [
    ...["mention", "comment_mention", "show", "access_request", "access_granted", "reminder", "unknown", "meeting", "google_reconnect"].map((kind) => ({ ...base, kind })),
    { ...base, actorName: null, kind: "sent_to_you" },
    { ...base, kind: "sent_to_you", detail: { label: "the row ‘Task’" } },
    { ...base, kind: "review", params: { event: "review.completed", title: "Plan", outcome: "changes_requested" as const } },
    { ...base, kind: "x", params: { event: "row.person_added" }, groupCount: 3 },
    { ...base, kind: "mention", params: { event: "from.a.later.version" } },
  ];
  for (const n of notes) assert.deepEqual(inboxSentence(n, t), inboxSentence(n), n.kind);
});
