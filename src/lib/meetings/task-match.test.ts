/* The matcher that says "this is already a task": the same task in other words is found; near misses never are. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { bestMatch, contentWords, doneOptionIds, likeWords, matchScore, MATCH_MIN, normalTitle, stem } from "./task-match";

const row = (title: string, extra: Partial<{ assigneeIds: string[]; due: string; done: boolean }> = {}) => ({ id: title, title, ...extra });
const hit = (a: string, b: string, o: { owner?: string; who?: string[]; project?: string } = {}) => matchScore({ text: a, ownerUserId: o.owner, projectHint: o.project }, row(b, { assigneeIds: o.who })) >= MATCH_MIN;

test("words: stop words go, verbs and plurals meet, Devanagari stays whole", () => {
  assert.deepEqual(contentWords("Send the invoices to Asha"), ["send", "invoic", "asha"]);
  assert.equal(stem("invoice"), stem("invoiced"));
  assert.equal(stem("planned"), stem("plan"));
  assert.equal(stem("companies"), stem("company"));
  assert.equal(stem("pricing"), stem("price"));
  assert.equal(stem("fixes"), stem("fix"));
  assert.deepEqual(contentWords("रिपोर्ट को भेजना है"), ["रिपोर्ट", "भेजना"]);
  assert.equal(normalTitle("  Fix: Login-bug!  "), "fix login bug");
});

test("the same task is found", () => {
  assert.ok(hit("Send invoice to Asha", "send invoice to asha."));
  assert.ok(hit("Send the invoices to Asha", "Send invoice to Asha"), "plural and article");
  assert.ok(hit("Finish the Q3 pricing deck", "Q3 pricing deck"), "a verb that only says work on it");
  assert.ok(hit("Updating the vendor onboarding checklist", "Update vendor onboarding checklist"));
  assert.ok(hit("Fix login bug on iOS today", "Fix the login bug on iOS"));
  assert.ok(hit("Fix the checkout login bug", "Fix checkout login bug (web)"), "one more word beside three shared");
  assert.ok(hit("Apex: migrate billing export", "Migrate billing export", { project: "Apex" }), "the project's name is left out of the title");
  assert.ok(hit("क्लाइंट को रिपोर्ट भेजना", "क्लाइंट रिपोर्ट भेजना"));
});

test("near misses are never offered", () => {
  assert.ok(!hit("Send invoice to Asha", "Send invoice to Ravi"));
  assert.ok(!hit("Fix login bug on iOS", "Fix login bug on Android"));
  assert.ok(!hit("Send invoice 114 to Asha", "Send invoice 115 to Asha"));
  assert.ok(!hit("Prepare Q3 pricing deck", "Prepare Q4 pricing deck"));
  assert.ok(!hit("Review release notes v2", "Review release notes"), "a number on one side only");
  assert.ok(!hit("Fix the page", "Fix the login page"), "two shared words and one more is not enough");
  assert.ok(!hit("Review the invoice", "Send the invoice"));
  assert.ok(!hit("Update the page", "Finish the page"), "one meaningful word");
  assert.ok(!hit("Call the vendor", "Email the vendor"));
  assert.ok(!hit("Do it", "Do it later"));
  assert.ok(!hit("क्लाइंट को रिपोर्ट भेजना", "क्लाइंट को बिल भेजना"));
});

test("the opposite task and swapped people are never offered", () => {
  assert.ok(!hit("Do not renew the vendor contract", "Renew the vendor contract"));
  assert.ok(!hit("Cancel the vendor contract renewal", "Vendor contract renewal"));
  assert.ok(!hit("Stop sending weekly sales report", "Sending weekly sales report"));
  assert.ok(!hit("Don't ship the billing export", "Ship the billing export"));
  assert.ok(!hit("क्लाइंट को रिपोर्ट मत भेजना", "क्लाइंट को रिपोर्ट भेजना"));
  assert.ok(!hit("Asha sends the invoice to Ravi", "Ravi sends the invoice to Asha"), "the same words, the other way round");
  assert.ok(hit("Do not renew the vendor contract", "Do not renew vendor contracts"), "the same refusal on both sides is the same task");
  assert.ok(hit("Cancel the vendor contract renewal", "Cancel vendor contract renewals"));
});

test("assignee: the same one raises, a different one lowers; done rows are never offered", () => {
  const item = { text: "Migrate the billing export job", ownerUserId: "u1" };
  const same = matchScore(item, row("Migrate billing export job", { assigneeIds: ["u1"] }));
  const none = matchScore(item, row("Migrate billing export job"));
  const other = matchScore(item, row("Migrate billing export job", { assigneeIds: ["u2"] }));
  assert.ok(same > none && none > other);
  assert.ok(other < MATCH_MIN, "the same words for someone else is another task");
  assert.equal(matchScore(item, row("Migrate the billing export job", { assigneeIds: ["u2"] })), 0, "the very same title for someone else: theirs, never offered");
  assert.ok(matchScore(item, row("Migrate the billing export job", { assigneeIds: ["u2", "u1"] })) >= MATCH_MIN, "shared with the owner is the owner's too");
  assert.ok(matchScore({ text: item.text }, row("Migrate the billing export job", { assigneeIds: ["u2"] })) >= MATCH_MIN, "an item nobody owns may still be that task");
  assert.equal(matchScore(item, row("Migrate the billing export job", { done: true })), 0);
  const best = bestMatch(item, [row("Migrate billing export job", { assigneeIds: ["u2"] }), row("Migrate billing export job", { assigneeIds: ["u1"] }), row("Migrate billing import job")]);
  assert.deepEqual(best?.row.assigneeIds, ["u1"]);
  assert.equal(bestMatch(item, [row("Something else entirely")]), null);
});

test("the SQL narrowing holds every row the matcher would accept", () => {
  const pairs: [string, string][] = [["Send the invoices to Asha", "Send invoice to Asha"], ["Finish the Q3 pricing deck", "Q3 pricing deck"], ["Fix the checkout login bug", "Fix checkout login bug (web)"], ["Updating the company policies", "Update company policy"]];
  for (const [a, b] of pairs) {
    const { starts, need } = likeWords({ text: a });
    assert.ok(starts.every((s) => /^[\p{L}\p{M}\p{N}]+$/u.test(s)));
    assert.ok(starts.filter((s) => b.toLowerCase().includes(s)).length >= need, `${a} / ${b}`);
  }
  assert.deepEqual(likeWords({ text: "Do it" }).starts, []);
});

test("done options: the complete group, or the name when the column has no groups", () => {
  assert.deepEqual(doneOptionIds([{ id: "a", name: "Open", group: "todo" }, { id: "b", name: "Shipped it", group: "complete" }, { id: "c", name: "Done", group: "in_progress" }]), ["b"]);
  assert.deepEqual(doneOptionIds([{ id: "a", name: "To do" }, { id: "b", name: "Done" }, { id: "c", name: "Cancelled" }]), ["b", "c"]);
  assert.deepEqual(doneOptionIds([{ id: "a", name: "Backlog" }, { id: "b", name: "Doing" }, { id: "c", name: "Live" }]), ["c"], "without groups the last option is the finished one, as on the board");
  assert.deepEqual(doneOptionIds([{ id: "a", name: "Open" }]), [], "one option says nothing");
});
