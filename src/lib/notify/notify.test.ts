import assert from "node:assert/strict";
import { test } from "node:test";
import { CATEGORIES, DEFAULT_CHOICES, NOTIFICATION_KINDS, categoryOf, inCategoryTab, resolveChoices } from "./categories";
import { buildPushPayload, clean, PUSH_MAX_BYTES, sentence, type NotifyEvent } from "./sentences";
import { ROUTES, commentReceivers, mayReceive } from "./routing";
import { FOLD_MAX_AGE_MS, FOLD_UPDATE_WINDOW_MS, MAX_TARGET_IDS, foldInto, groupKeys, shouldFold } from "./folding";
import { emailSubject, onRead, planEmail, planEmailRun, planPush, pushAction, pushOutcome } from "./delivery";
import { buildDigestLines, digestWindow, isDigestDue, signDigestToken, verifyDigestToken } from "./digest";
import { readFileSync } from "node:fs";

const T0 = new Date("2026-12-22T10:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const ID = "11111111-2222-3333-4444-555555555555";

test("categoryOf covers every kind in the schema, and every category is used", () => {
  const schema = readFileSync(new URL("../../server/db/schema.ts", import.meta.url), "utf8");
  const line = schema.split("\n").find((l) => l.includes('"client_invited"') && l.includes("$type<"))!;
  const kinds = [...line.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).filter((k) => k !== "kind");
  assert.ok(kinds.length >= 14);
  for (const k of kinds) assert.ok((NOTIFICATION_KINDS as readonly string[]).includes(k), `${k} missing from NOTIFICATION_KINDS`);
  for (const k of NOTIFICATION_KINDS) assert.ok((CATEGORIES as readonly string[]).includes(categoryOf(k)));
  assert.equal(categoryOf("comment_mention"), "mention");
  assert.equal(categoryOf("google_reconnect"), "system");
  assert.equal(categoryOf("something_new"), "update");
  for (const c of CATEGORIES) assert.ok(Object.values(NOTIFICATION_KINDS).some((k) => categoryOf(k) === c) || c === "meeting" || c === "update", c);
});

test("tabs and choices", () => {
  assert.ok(inCategoryTab("reminder", "other") && inCategoryTab("meeting", "other") && !inCategoryTab("review", "other"));
  assert.ok(inCategoryTab("review", "all") && inCategoryTab("assignment", "assignment"));
  const c = resolveChoices({ update: { push: true }, mention: "x", bogus: 1 });
  assert.equal(c.update.push, true);
  assert.equal(c.update.email, false);
  assert.deepEqual(c.mention, DEFAULT_CHOICES.mention);
  assert.deepEqual(resolveChoices(null), DEFAULT_CHOICES);
});

test("sentences are the PRD's", () => {
  assert.equal(sentence("mention.created", { actor: "Rohit", title: "Brief" }), "Rohit mentioned you in Brief");
  assert.equal(sentence("comment.created", { actor: "Priya", title: "Brief" }), "Priya commented on Brief");
  assert.equal(sentence("comment.created", { actor: "Priya", title: "Brief", count: 3 }), "Priya commented 3 times on Brief");
  assert.equal(sentence("comment.resolved", { actor: "Madhav", title: "Brief" }), "Madhav resolved your thread on Brief");
  assert.equal(sentence("row.person_added", { actor: "Madhav", title: "TASK-42" }), "Madhav assigned you to TASK-42");
  assert.equal(sentence("row.person_added", { actor: "Madhav", count: 12 }), "Madhav assigned you 12 tasks");
  assert.equal(sentence("review.requested", { actor: "Rohit", title: "Brief" }), "Rohit asked you to review Brief");
  assert.equal(sentence("form.submitted", { title: "Website enquiry" }), "New answer on Website enquiry");
  assert.equal(sentence("teamspace.member_added", { title: "Design" }), "You were added to Design");
  assert.equal(sentence("meeting.added", { actor: "Arnav", title: "Morning scrum" }), "Arnav added you to the meeting Morning scrum");
  assert.equal(sentence("table.recompute_failed", { title: "Tasks" }), "A calculation in Tasks stopped. Open the table to recalculate.");
  assert.equal(sentence("user.removed", { actor: "Rahul", title: "Website sync" }), "API token Website sync is paused because Rahul left");
  assert.equal(sentence("mention.created", { actor: "Rohit", title: "Brief", hideTitle: true }), "Rohit mentioned you in a page");
  assert.equal(sentence("mention.created", {}), "Someone mentioned you in a page");
  assert.equal(clean("a\nb\u0000   c", 10), "a b c");
});

test("every event has a route and a sentence", () => {
  for (const e of Object.keys(ROUTES) as NotifyEvent[]) assert.ok(sentence(e, { actor: "A", title: "T" }).length > 0);
});

test("push payload: fixed sentence, no extras, under 400 bytes whatever the names are", () => {
  const p = buildPushPayload({ id: ID, event: "mention.created", actor: "Rohit", title: "Brief" });
  assert.deepEqual(p, { n: ID, url: `/inbox?n=${ID}`, title: "Polarein", body: "Rohit mentioned you in Brief" });
  assert.equal(buildPushPayload({ id: ID, event: "mention.created", actor: "Rohit", title: "Brief" }, { hideTitles: true }).body, "Rohit mentioned you in a page");
  for (const event of Object.keys(ROUTES) as NotifyEvent[]) {
    const big = buildPushPayload({ id: ID, event, actor: "😀".repeat(500), title: "é".repeat(900), count: 12 });
    assert.ok(new TextEncoder().encode(JSON.stringify(big)).length <= PUSH_MAX_BYTES, event);
  }
  assert.throws(() => buildPushPayload({ id: "../x?a=b", event: "mention.created" }));
});

test("receiver rules", () => {
  const base = { event: "comment.created" as const, isActor: false, isClient: false, active: true };
  assert.deepEqual(mayReceive(base), { ok: true });
  assert.deepEqual(mayReceive({ ...base, isActor: true }), { ok: false, reason: "own_action" });
  assert.deepEqual(mayReceive({ ...base, event: "table.recompute_failed", isActor: true }), { ok: true });
  assert.deepEqual(mayReceive({ ...base, active: false }), { ok: false, reason: "inactive" });
  assert.deepEqual(mayReceive({ ...base, muted: true }), { ok: false, reason: "muted" });
  assert.deepEqual(mayReceive({ ...base, event: "mention.created", muted: true }), { ok: true });
  assert.deepEqual(mayReceive({ ...base, event: "row.person_added", muted: true }), { ok: true });
  // clients: mentions, and comments only in their own thread
  assert.deepEqual(mayReceive({ ...base, isClient: true }), { ok: false, reason: "client_not_allowed" });
  assert.deepEqual(mayReceive({ ...base, isClient: true, inOwnClientThread: true }), { ok: true });
  assert.deepEqual(mayReceive({ ...base, isClient: true, event: "mention.created" }), { ok: true });
  assert.deepEqual(mayReceive({ ...base, isClient: true, event: "row.person_added", inOwnClientThread: true }), { ok: false, reason: "client_not_allowed" });
  assert.deepEqual(mayReceive({ ...base, isClient: true, event: "form.submitted" }), { ok: false, reason: "client_not_allowed" });
  assert.deepEqual(commentReceivers({ inThread: ["a", "b"], followers: ["b", "c", "d"], mentioned: ["c"], author: "a" }), ["b", "d"]);
});

test("folding windows", () => {
  const item = { groupKey: groupKeys.assign("u1", "t1"), readAt: null, archivedAt: null, createdAt: T0, updatedAt: T0 };
  assert.equal(shouldFold(item, groupKeys.assign("u1", "t1"), at(FOLD_UPDATE_WINDOW_MS - 1)), true);
  assert.equal(shouldFold(item, groupKeys.assign("u1", "t1"), at(FOLD_UPDATE_WINDOW_MS)), false);
  const live = { ...item, updatedAt: at(9 * 60_000 + 30_000) };
  assert.equal(shouldFold(live, item.groupKey, at(FOLD_MAX_AGE_MS - 1)), true);
  assert.equal(shouldFold(live, item.groupKey, at(FOLD_MAX_AGE_MS)), false);
  assert.equal(shouldFold({ ...item, readAt: T0 }, item.groupKey, at(1)), false);
  assert.equal(shouldFold({ ...item, archivedAt: T0 }, item.groupKey, at(1)), false);
  assert.equal(shouldFold(item, groupKeys.assign("u2", "t1"), at(1)), false);
  assert.equal(shouldFold(null, item.groupKey, at(1)), false);
  assert.equal(shouldFold({ ...item, groupKey: "mention:x" }, "mention:x", at(1)), false);
  let f = { groupCount: 1, params: {} as { target_ids?: string[] } };
  for (let i = 0; i < 60; i++) { const r = foldInto(f, `r${i % 55}`); f = { groupCount: r.groupCount, params: r.params }; }
  assert.equal(f.groupCount, 61);
  assert.equal(f.params.target_ids!.length, MAX_TARGET_IDS);
  assert.equal(new Set(f.params.target_ids).size, MAX_TARGET_IDS);
});

test("push timing", () => {
  const base = { now: T0, categoryPush: true, hasDevice: true, canFold: false, appVisible: false };
  assert.deepEqual(planPush(base), { state: "pending", pushAfter: T0 });
  assert.equal(planPush({ ...base, canFold: true }).pushAfter?.getTime(), T0.getTime() + 30_000);
  assert.equal(planPush({ ...base, appVisible: true }).pushAfter?.getTime(), T0.getTime() + 20_000);
  assert.equal(planPush({ ...base, canFold: true, appVisible: true }).pushAfter?.getTime(), T0.getTime() + 30_000);
  assert.equal(planPush({ ...base, categoryPush: false }).state, "none");
  assert.equal(planPush({ ...base, hasDevice: false }).state, "none");
  const item = { state: "pending" as const, pushAfter: at(20_000), readAt: null, archivedAt: null, canOpen: true };
  assert.equal(pushAction({ ...item, now: at(19_999) }), "wait");
  assert.equal(pushAction({ ...item, now: at(20_000) }), "send");
  assert.equal(pushAction({ ...item, now: at(20_000), readAt: at(10_000) }), "skip");
  assert.equal(pushAction({ ...item, now: at(20_000), canOpen: false }), "skip");
  assert.equal(pushAction({ ...item, now: at(20_000), state: "sent" as never }), "none");
  assert.equal(onRead("pending"), "skipped");
  assert.equal(onRead("sent"), "sent");
  assert.deepEqual(pushOutcome(201, 0, T0), { kind: "sent" });
  assert.deepEqual(pushOutcome(410, 0, T0), { kind: "revoke_device" });
  assert.deepEqual(pushOutcome(503, 0, T0), { kind: "retry", after: at(30_000) });
  assert.deepEqual(pushOutcome(429, 1, T0), { kind: "retry", after: at(120_000) });
  assert.deepEqual(pushOutcome(500, 2, T0), { kind: "retry", after: at(600_000) });
  assert.deepEqual(pushOutcome(500, 3, T0), { kind: "failed" });
  assert.deepEqual(pushOutcome(400, 0, T0), { kind: "failed" });
});

test("email timing", () => {
  const base = { now: T0, categoryEmail: true, delayMinutes: 30, emailEnabled: true, hasAddress: true };
  assert.deepEqual(planEmail(base), { state: "pending", dueAt: at(30 * 60_000) });
  for (const off of [{ categoryEmail: false }, { delayMinutes: null }, { emailEnabled: false }, { hasAddress: false }, { delayMinutes: 7 }]) assert.equal(planEmail({ ...base, ...off }).state, "none");
  const it = (id: string, due: number, o = {}) => ({ id, state: "pending" as const, dueAt: at(due), readAt: null, archivedAt: null, canOpen: true, ...o });
  const run = planEmailRun([it("a", 100), it("b", 50), it("c", 999_999), it("d", 10, { readAt: at(5) }), it("e", 10, { canOpen: false })], at(1000), 0);
  assert.deepEqual(run, { send: ["b", "a"], skip: ["d", "e"], mail: true });
  assert.equal(planEmailRun([it("a", 100)], at(1000), 6).mail, false);
  assert.deepEqual(planEmailRun([it("a", 100)], at(1000), 6).send, []);
  assert.equal(planEmailRun([it("a", 100)], at(1000), 5).mail, true);
  assert.equal(planEmailRun([], at(1000), 0).mail, false);
  assert.equal(emailSubject(3), "3 things need your attention");
  assert.equal(emailSubject(1), "1 thing needs your attention");
});

test("digest lines never hold text and are never empty", () => {
  assert.equal(buildDigestLines([]), null);
  assert.equal(buildDigestLines([{ teamspace: "Design", title: "Brief", editors: [], rowsUpdated: 0, newComments: 0 }]), null);
  const d = buildDigestLines([
    { teamspace: "Design", title: "Brief", editors: ["Arnav", "Priya", "Madhav"], rowsUpdated: 0, newComments: 3 },
    { teamspace: "Ops", title: "Tasks", editors: ["Arnav"], rowsUpdated: 1, newComments: 1 },
    { teamspace: "Design", title: "Logo", editors: ["Priya", "Arnav"], rowsUpdated: 0, newComments: 0 },
  ])!;
  assert.deepEqual(d.groups, [
    { teamspace: "Design", lines: ["Brief: edited by Arnav and 2 others, 3 new comments", "Logo: edited by Priya and Arnav"] },
    { teamspace: "Ops", lines: ["Tasks: edited by Arnav, 1 row updated, 1 new comment"] },
  ]);
  const many = Array.from({ length: 52 }, (_, i) => ({ teamspace: "T", title: `P${i}`, editors: ["A"], rowsUpdated: 0, newComments: 0 }));
  const m = buildDigestLines(many)!;
  assert.equal(m.shown, 40);
  assert.equal(m.more, 12);
  assert.equal(m.groups[0].lines.length, 40);
});

test("digest schedule", () => {
  const base = { enabled: true, hour: 9, weekdaysOnly: false, timeZone: "Asia/Kolkata", lastDigestAt: null, emailEnabled: true };
  const nine = new Date("2026-12-22T03:30:00Z"); // Tue 09:00 IST
  assert.equal(isDigestDue({ ...base, now: nine }), true);
  assert.equal(isDigestDue({ ...base, now: new Date("2026-12-22T04:30:00Z") }), false);
  assert.equal(isDigestDue({ ...base, now: nine, enabled: false }), false);
  assert.equal(isDigestDue({ ...base, now: nine, emailEnabled: false }), false);
  assert.equal(isDigestDue({ ...base, now: nine, lastDigestAt: new Date("2026-12-22T03:00:30Z") }), false); // already sent today
  assert.equal(isDigestDue({ ...base, now: nine, lastDigestAt: new Date("2026-12-21T03:30:00Z") }), true);
  const sat = new Date("2026-12-26T03:30:00Z");
  assert.equal(isDigestDue({ ...base, now: sat }), true);
  assert.equal(isDigestDue({ ...base, now: sat, weekdaysOnly: true }), false);
  assert.equal(isDigestDue({ ...base, now: nine, timeZone: "Not/AZone", hour: 3 }), true); // falls back to UTC (03:30)
  assert.deepEqual(digestWindow(null, T0), { since: at(-86_400_000), until: T0 });
  assert.deepEqual(digestWindow(at(-5), T0), { since: at(-5), until: T0 });
});

test("unsubscribe token", () => {
  const t = signDigestToken(ID, 2, "s3cret-s3cret");
  assert.deepEqual(verifyDigestToken(t, "s3cret-s3cret"), { userId: ID, epoch: 2 });
  assert.equal(verifyDigestToken(t, "other"), null);
  assert.equal(verifyDigestToken(t.replace(".2.", ".3."), "s3cret-s3cret"), null);
  assert.equal(verifyDigestToken(`${t}x`, "s3cret-s3cret"), null);
  assert.equal(verifyDigestToken("junk", "s3cret-s3cret"), null);
  assert.throws(() => signDigestToken(ID, 0, ""));
});
