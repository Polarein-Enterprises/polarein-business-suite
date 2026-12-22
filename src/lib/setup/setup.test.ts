import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDomain, emailDomain, firstAdminAllowed, inviteDomainAllows } from "./domain";
import { checkSetupToken, newSetupToken, signSetupCookie, verifySetupCookie, TOKEN_LOCK_MS, type SetupTokenState } from "./token";
import { canMoveSetupStatus, canSaveStep, firmDraftSchema, resumeStep, setupAccess } from "./steps";
import { canFinishSetup, toFixLater } from "./checks-types";
import { generalSettingsSchema, readGeneralSettings } from "../general-settings";

const now = new Date("2026-12-22T10:00:00Z");
const later = (ms: number) => new Date(now.getTime() + ms);

test("setup token: 256 bits, hash only, ten failures lock", () => {
  const { token, hash } = newSetupToken();
  assert.equal(Buffer.from(token, "base64url").length, 32);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(newSetupToken().token, token);

  let state: SetupTokenState = { status: "in_progress", setupTokenHash: hash, tokenFailures: 0, lockedUntil: null };
  assert.equal(checkSetupToken(state, ` ${token}\n`, now).ok, true);
  const hostile = ["", "x", hash, token.slice(1), `${token}a`, "a".repeat(1_000_000), null, 42, { toString: () => token }, newSetupToken().token];
  for (const bad of hostile) {
    const r = checkSetupToken(state, bad, now);
    assert.ok(!r.ok && r.reason === "wrong", String(bad).slice(0, 20));
    state = { ...state, ...r.patch };
  }
  assert.equal(state.tokenFailures, 10);
  assert.deepEqual(state.lockedUntil, later(TOKEN_LOCK_MS));
  const locked = checkSetupToken(state, "nope", later(TOKEN_LOCK_MS - 1));
  assert.ok(!locked.ok && locked.reason === "locked");
  // Junk tries never keep out whoever holds the token.
  assert.equal(checkSetupToken(state, token, later(TOKEN_LOCK_MS - 1)).ok, true);
  const after = checkSetupToken(state, "nope", later(TOKEN_LOCK_MS));
  assert.ok(!after.ok && after.reason === "wrong" && after.patch.tokenFailures === 1 && after.patch.lockedUntil === null);
  assert.equal(checkSetupToken(state, token, later(TOKEN_LOCK_MS)).ok, true);

  for (const s of [{ ...state, status: "complete" as const }, { ...state, setupTokenHash: null }]) {
    const r = checkSetupToken(s, token, later(TOKEN_LOCK_MS));
    assert.ok(!r.ok && r.reason === "unavailable");
  }
});

test("setup cookie: signed, 60 minutes, dies with the token", () => {
  const { hash } = newSetupToken();
  const c = signSetupCookie("s".repeat(32), hash, now);
  assert.equal(verifySetupCookie("s".repeat(32), c, hash, later(59 * 60_000)), true);
  const [exp, mac] = c.split(".");
  const bad: [string, string | null | undefined, string | null, Date][] = [
    ["s".repeat(32), c, hash, later(60 * 60_000)],
    ["t".repeat(32), c, hash, now],
    ["", c, hash, now],
    ["s".repeat(32), c, newSetupToken().hash, now],
    ["s".repeat(32), c, null, now],
    ["s".repeat(32), `${Number(exp) + 1}.${mac}`, hash, now],
    ["s".repeat(32), `${c}x`, hash, now],
    ["s".repeat(32), undefined, hash, now],
  ];
  for (const [secret, cookie, h, at] of bad) assert.equal(verifySetupCookie(secret, cookie, h, at), false);
});

test("domains: exact, no lookalikes, off when empty", () => {
  assert.equal(cleanDomain(" @Polarein.COM "), "polarein.com");
  for (const bad of ["", "localhost", "a b.com", "a@b.com", "http://a.com", "a..com", "-a.com", "a.com.", "a.com/x", "polarein.com\r\nBcc: x", "\u212Aite.com", "1.2.3.4", 5, null])
    assert.equal(cleanDomain(bad), null, String(bad));
  assert.equal(emailDomain("A@Polarein.COM"), "polarein.com");
  const d = "polarein.com";
  const cases: [string, string | null, "owner" | "admin" | "member" | "guest", boolean][] = [
    ["a@polarein.com", d, "member", true],
    ["a@POLAREIN.com", "@Polarein.com", "admin", true],
    ["a@evil.com", d, "member", false],
    ["a@evil.com", d, "owner", false],
    ["a@evil.com", d, "guest", true],
    ["a@evil.com", "", "member", true],
    ["a@evil.com", null, "admin", true],
    ["a@sub.polarein.com", d, "member", false],
    ["a@evilpolarein.com", d, "member", false],
    ["a@polarein.com.evil.com", d, "member", false],
    ["a@polarein.co", d, "member", false],
    ["a@polare\u0456n.com", d, "member", false],
    ["a@polarein.com@evil.com", d, "member", false],
    ["a@evil.com@polarein.com", d, "member", false],
    ["polarein.com", d, "member", false],
    ["a@polarein.com", "not a domain", "member", false],
  ];
  for (const [email, domain, role, want] of cases) assert.equal(inviteDomainAllows(email, domain, role), want, `${email} ${domain} ${role}`);
  assert.equal(firstAdminAllowed("a@polarein.com", true, d), true);
  for (const [e, v, dom] of [["a@polarein.com", false, d], ["a@polarein.com", "true", d], ["a@polarein.com", true, ""], ["a@x.com", true, d]] as const)
    assert.equal(firstAdminAllowed(e, v, dom), false);
});

test("wizard access, steps and draft", () => {
  const access: [Parameters<typeof setupAccess>[0], string][] = [
    [{ status: "not_started", workspaceExists: false, hasSetupCookie: false, isFirstAdmin: false }, "needs_token"],
    [{ status: "in_progress", workspaceExists: false, hasSetupCookie: true, isFirstAdmin: false }, "ok"],
    [{ status: "not_started", workspaceExists: true, hasSetupCookie: true, isFirstAdmin: true }, "gone"],
    [{ status: "in_progress", workspaceExists: true, hasSetupCookie: true, isFirstAdmin: false }, "gone"],
    [{ status: "workspace_created", workspaceExists: true, hasSetupCookie: true, isFirstAdmin: false }, "gone"],
    [{ status: "workspace_created", workspaceExists: true, hasSetupCookie: false, isFirstAdmin: true }, "ok"],
    [{ status: "complete", workspaceExists: true, hasSetupCookie: true, isFirstAdmin: true }, "gone"],
    [{ status: "complete", workspaceExists: false, hasSetupCookie: true, isFirstAdmin: true }, "gone"],
  ];
  for (const [a, want] of access) assert.equal(setupAccess(a), want, JSON.stringify(a));

  assert.equal(canSaveStep("firm", "in_progress"), true);
  assert.equal(canSaveStep("email", "in_progress"), false);
  assert.equal(canSaveStep("firm", "workspace_created"), false);
  assert.equal(canSaveStep("people", "workspace_created"), true);
  assert.equal(canSaveStep("finish", "complete"), false);
  assert.equal(canSaveStep("__proto__", "in_progress"), false);
  assert.equal(resumeStep("workspace_created", "firm"), "email");
  assert.equal(resumeStep("in_progress", "people"), "admin");
  assert.equal(resumeStep("in_progress", "junk"), "firm");
  assert.equal(canMoveSetupStatus("in_progress", "workspace_created"), true);
  assert.equal(canMoveSetupStatus("in_progress", "complete"), false);
  assert.equal(canMoveSetupStatus("complete", "in_progress"), false);

  const schema = firmDraftSchema(["en"]);
  const good = { name: " Polarein ", googleDomain: "@Polarein.com", timezone: "Asia/Kolkata", language: "en" };
  assert.deepEqual(schema.parse(good), { ...good, name: "Polarein", googleDomain: "polarein.com" });
  for (const patch of [{ name: "" }, { name: "a".repeat(81) }, { name: "a\r\nBcc: x" }, { googleDomain: "" }, { timezone: "Mars/Base" }, { language: "hi" }, { role: "owner" }])
    assert.equal(schema.safeParse({ ...good, ...patch }).success, false, JSON.stringify(patch));

  assert.equal(canFinishSetup([]), false);
  assert.equal(canFinishSetup([{ id: "google", title: "Google", status: "skipped" }]), false);
  const results = [{ id: "google", title: "Google", status: "passed" }, { id: "smtp", title: "Mail", status: "failed" }] as const;
  assert.equal(canFinishSetup(results), true);
  assert.deepEqual(toFixLater(results).map((r) => r.id), ["smtp"]);
});

test("a stored domain limit is never silently switched off", () => {
  const read = (v: unknown) => readGeneralSettings({ "workspace.googleDomain": v })["workspace.googleDomain"];
  assert.equal(read("@XN--e1afmkfd.XN--p1ai"), "xn--e1afmkfd.xn--p1ai");
  for (const bad of ["not a domain", "example", ["example.com"], 7]) {
    assert.notEqual(read(bad), "", String(bad));
    assert.equal(inviteDomainAllows("x@example.com", read(bad), "member"), false, String(bad));
  }
  for (const off of ["", "  ", undefined, null]) assert.equal(read(off), "");
  assert.equal(generalSettingsSchema.safeParse({ "workspace.googleDomain": "firm.xn--p1ai" }).success, true);
  assert.equal(generalSettingsSchema.safeParse({ "workspace.googleDomain": "not a domain" }).success, false);
  assert.equal(generalSettingsSchema.safeParse({ "workspace.googleDomain": "" }).success, true);
});
