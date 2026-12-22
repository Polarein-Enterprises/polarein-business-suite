import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanMessage, cleanName, parsePasteList, MAX_PASTE_CHARS } from "./parse";
import { effectiveStatus, nextStatus, type InvitationAction, type InvitationStatus } from "./state";
import { expiresAt, expiryDays, resendCheck } from "./expiry";
import { maskEmail } from "./mask";

const rows = (text: string) => {
  const r = parsePasteList(text);
  assert.ok(r.ok, text);
  return r.rows.map((x) => [x.status, x.email, x.name]);
};

test("pasted forms and hostile input", () => {
  const cases: [string, unknown[][]][] = [
    ["a@x.com, b@x.com; c@x.com\nd@x.com", [["ok", "a@x.com", null], ["ok", "b@x.com", null], ["ok", "c@x.com", null], ["ok", "d@x.com", null]]],
    ["a@x.com b@x.com\tc@x.com,,;\r\n", [["ok", "a@x.com", null], ["ok", "b@x.com", null], ["ok", "c@x.com", null]]],
    ["Priya Iyer <Priya@X.com>", [["ok", "priya@x.com", "Priya Iyer"]]],
    ['"Iyer, Priya" <priya@x.com>; <b@x.com>', [["ok", "priya@x.com", "Iyer, Priya"], ["ok", "b@x.com", null]]],
    ["Priya [p@x.com](mailto:p@x.com)", [["ok", "p@x.com", "Priya"]]],
    ["Priya [p@x.com](mailto:evil@x.com)", [["malformed", null, null]]],
    ["mailto:p@x.com", [["ok", "p@x.com", null]]],
    ["a@x.com, A@X.COM, Ann <a@x.com>", [["ok", "a@x.com", "Ann"], ["duplicate", "a@x.com", null], ["duplicate", "a@x.com", "Ann"]]],
    ["Iyer, Priya <p@x.com>", [["malformed", null, null], ["ok", "p@x.com", "Priya"]]],
    ["a@x.com\r\nBcc: v@evil.com", [["ok", "a@x.com", null], ["malformed", null, null]]],
    ["a@x.com\u2028Subject: hi", [["ok", "a@x.com", null], ["malformed", null, null]]],
    ["a@x.com%0ABcc:v@evil.com", [["invalid_email", null, null]]],
    ["Ann\u202e <a@x.com>", [["bad_name", "a@x.com", null]]],
    ["Ann\u0000 <a@x.com>", [["bad_name", "a@x.com", null]]],
    ['"ceo@firm.com" <a@x.com>', [["bad_name", "a@x.com", null]]],
    [`${"n".repeat(81)} <a@x.com>`, [["name_too_long", "a@x.com", null]]],
    ["Ann <a@x.com> <b@x.com>", [["malformed", null, null]]],
    ["Ann <a@x.com", [["malformed", null, null]]],
    ["priya, not-an-email@, a@b", [["malformed", null, null], ["invalid_email", null, null], ["invalid_email", null, null]]],
    ["\u212Aate@x.com", [["invalid_email", null, null]]],
    ["\ufeffa@x.com", [["ok", "a@x.com", null]]],
    [`${"a".repeat(250)}@x.com`, [["invalid_email", null, null]]],
  ];
  for (const [text, want] of cases) assert.deepEqual(rows(text), want, JSON.stringify(text));
});

test("limits", () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => `u${i}@x.com`).join("\n");
  assert.equal(rows(list(50)).length, 50);
  assert.equal(rows(`${list(50)}\n${list(50)}`).length, 100); // duplicates don't count
  assert.deepEqual(parsePasteList(list(51)), { ok: false, error: "too_many" });
  assert.deepEqual(parsePasteList("junk,".repeat(51)), { ok: false, error: "too_many" });
  assert.deepEqual(parsePasteList("a".repeat(MAX_PASTE_CHARS + 1)), { ok: false, error: "too_long" });
  assert.deepEqual(parsePasteList(" ,;\n"), { ok: false, error: "empty" });
  const started = Date.now();
  for (const evil of ['"', "<", "a ", "[", "<a"]) parsePasteList(evil.repeat(MAX_PASTE_CHARS / evil.length));
  assert.ok(Date.now() - started < 2000, "no runaway backtracking");

  assert.deepEqual(cleanName("  "), { ok: true, name: null });
  assert.equal(cleanName("क\u094d\u200dष").ok, true); // ZWJ is part of Indic spelling
  assert.equal(cleanName("a\nb").ok, false);
  assert.deepEqual(cleanMessage("Hi\r\nthere"), { ok: true, message: "Hi\nthere" });
  assert.equal(cleanMessage("😀".repeat(500)).ok, true);
  assert.equal(cleanMessage("a".repeat(501)).ok, false);
  assert.equal(cleanMessage("a\u202eb").ok, false);
});

const now = new Date("2026-12-22T10:00:00Z");
const at = (ms: number) => new Date(now.getTime() + ms);

test("state transitions", () => {
  const actions: InvitationAction[] = ["accept", "revoke", "edit", "expire", "resend"];
  const table: [InvitationStatus, Date, (InvitationStatus | null)[]][] = [
    ["pending", at(1), ["accepted", "revoked", "pending", null, "pending"]],
    ["pending", now, [null, null, null, "expired", "pending"]],
    ["pending", new Date("junk"), [null, null, null, "expired", "pending"]],
    ["expired", at(1000), [null, null, null, null, "pending"]],
    ["accepted", at(1000), [null, null, null, null, null]],
    ["accepted", at(-1), [null, null, null, null, null]],
    ["revoked", at(1000), [null, null, null, null, null]],
  ];
  for (const [status, expires, want] of table)
    assert.deepEqual(actions.map((a) => nextStatus({ status, expiresAt: expires }, a, now)), want, `${status} ${String(expires)}`);
  assert.equal(effectiveStatus({ status: "pending", expiresAt: at(-1) }, now), "expired");
});

test("expiry and resend limits", () => {
  assert.deepEqual([7, 14, 30, 0, 1000, "7", undefined].map(expiryDays), [7, 14, 30, 14, 14, 14, 14]);
  assert.deepEqual(expiresAt(7, now), at(7 * 86_400_000));
  const inv = { status: "pending" as const, expiresAt: at(1000), sendCount: 1, lastSentAt: at(-60_000) };
  assert.deepEqual(resendCheck(inv, now), { ok: true });
  assert.deepEqual(resendCheck({ ...inv, sendCount: 4, lastSentAt: null }, now), { ok: true });
  assert.deepEqual(resendCheck({ ...inv, sendCount: 5 }, now), { ok: false, reason: "too_many" });
  assert.deepEqual(resendCheck({ ...inv, sendCount: NaN }, now), { ok: false, reason: "too_many" });
  assert.deepEqual(resendCheck({ ...inv, lastSentAt: at(-59_999) }, now), { ok: false, reason: "too_soon", retryAt: at(1) });
  assert.deepEqual(resendCheck({ ...inv, status: "revoked" }, now), { ok: false, reason: "closed" });
});

test("masked email", () => {
  assert.equal(maskEmail("priya@polarein.in"), "p***@polarein.in");
  assert.equal(maskEmail("ab@x.com"), "a***@x.com");
  assert.equal(maskEmail("a@x.com"), "***@x.com");
  for (const bad of ["", "priya", "a b@x.com", "<script>@x.com", "a@x.com\nBcc: y@z.com"]) assert.equal(maskEmail(bad), "***", bad);
});
