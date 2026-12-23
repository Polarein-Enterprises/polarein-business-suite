import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop } from "@/lib/props/types";
import {
  BusyError,
  byteBudget,
  formUploadLimit,
  buildFormRowPayload,
  capStream,
  checkFormRateLimit,
  cleanFormUrl,
  clientIp,
  FORM_RATE,
  formUpdateSchema,
  isAllowedFormUpload,
  isFormEligibleProp,
  nextOpening,
  isHoneypotTripped,
  TooLargeError,
} from "./forms";

const mk = (part: Pick<Prop, "id" | "name" | "type"> & Partial<Prop>): Prop => ({ options: [], config: {}, description: null, ...part });

test("PBS-7.2.11 form schema and honeypot validate cleanly", () => {
  assert.equal(isHoneypotTripped(""), false);
  assert.equal(isHoneypotTripped("spam bot"), true);

  const ok = formUpdateSchema.safeParse({
    title: "Client Intake",
    thankYou: "Received!",
    fields: [{ propId: "name", required: true }],
  });
  assert.equal(ok.success, true);
});

test("PBS-7.2.11 buildFormRowPayload enforces required fields, applies hidden pre-fills and attaches uploaded files", () => {
  const props: Prop[] = [
    mk({ id: "title", name: "Name", type: "title" }),
    mk({ id: "email", name: "Email", type: "email" }),
    mk({ id: "status", name: "Status", type: "status", options: [{ id: "new", name: "New", color: "blue" }] }),
    mk({ id: "dt", name: "Submitted", type: "date" }),
    mk({ id: "att", name: "Attachment", type: "files" }),
  ];
  const fields = [
    { propId: "title", required: true },
    { propId: "email", required: true },
    { propId: "status", hidden: true, defaultValue: "new" },
    { propId: "dt", hidden: true, defaultValue: "@today" },
    { propId: "att" },
  ];

  const missing = buildFormRowPayload({
    fields,
    props,
    submitted: { title: "Alice" },
    uploadedFiles: {},
    todayISO: "2026-12-14",
  });
  assert.equal(missing.ok, false);

  const good = buildFormRowPayload({
    fields,
    props,
    submitted: { title: "Alice", email: "alice@example.com" },
    uploadedFiles: { att: [{ name: "brief.pdf", url: "/api/files/11111111-1111-4111-8111-111111111111" }] },
    todayISO: "2026-12-14",
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.title, "Alice");
    assert.equal(good.cells.email, "alice@example.com");
    assert.equal(good.cells.status, "new");
    assert.equal(good.cells.dt, "2026-12-14");
    assert.equal((good.cells.att as { name: string }[])[0].name, "brief.pdf");
  }
});

/** The route's Postgres upsert, as a Map. */
const fakeHits = () => {
  const m = new Map<string, number>();
  return async (bucket: string, w: Date) => {
    const k = `${bucket}@${w.toISOString()}`;
    m.set(k, (m.get(k) ?? 0) + 1);
    return m.get(k)!;
  };
};

test("rate limiter: per IP per minute, per form cap, new window resets", async () => {
  const hit = fakeHits();
  for (let i = 0; i < FORM_RATE.perIp; i++) assert.equal(await checkFormRateLimit({ ipHash: "a", formId: "f" }, hit, 1000 + i), true);
  assert.equal(await checkFormRateLimit({ ipHash: "a", formId: "f" }, hit, 2000), false);
  assert.equal(await checkFormRateLimit({ ipHash: "b", formId: "f" }, hit, 2000), true);
  assert.equal(await checkFormRateLimit({ ipHash: "a", formId: "f" }, hit, 61_000), true);

  // Unknown IP (no TRUST_PROXY): only the per-form cap applies, so rotating anything client-set can't bypass it.
  const h2 = fakeHits();
  for (let i = 0; i < FORM_RATE.perForm; i++) assert.equal(await checkFormRateLimit({ ipHash: null, formId: "g" }, h2, 5000), true);
  assert.equal(await checkFormRateLimit({ ipHash: null, formId: "g" }, h2, 5000), false);
  assert.equal(await checkFormRateLimit({ ipHash: null, formId: "other" }, h2, 5000), true);
});

test("clientIp ignores X-Forwarded-For unless TRUST_PROXY is set, then takes the hop our proxy added", () => {
  const h = new Headers({ "x-forwarded-for": "6.6.6.6, 10.0.0.9" });
  assert.equal(clientIp(h, undefined), null);
  assert.equal(clientIp(h, ""), null);
  assert.equal(clientIp(h, "1"), "10.0.0.9");
  assert.equal(clientIp(h, "true"), "10.0.0.9");
  assert.equal(clientIp(h, "2"), "6.6.6.6");
  assert.equal(clientIp(new Headers({ "x-real-ip": "1.2.3.4" }), "1"), "1.2.3.4");
});

test("capStream errors past the byte cap instead of trusting Content-Length", async () => {
  const body = (n: number) => new Response(new Uint8Array(n)).body!;
  assert.equal((await new Response(capStream(body(1000), 1000)).arrayBuffer()).byteLength, 1000);
  await assert.rejects(new Response(capStream(body(1001), 1000)).arrayBuffer(), (e: unknown) => e instanceof TooLargeError || (e as { cause?: unknown }).cause instanceof TooLargeError);
});

test("upload allowlist: images, pdf, office, text, zip in; html, svg, programs out", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const txt = new TextEncoder().encode("hello");
  assert.equal(isAllowedFormUpload("a.png", "image/png", png), true);
  assert.equal(isAllowedFormUpload("brief.pdf", "application/pdf", new TextEncoder().encode("%PDF-1.7")), true);
  assert.equal(isAllowedFormUpload("cv.docx", "application/zip", new Uint8Array([0x50, 0x4b, 3, 4])), true);
  assert.equal(isAllowedFormUpload("notes.txt", "text/plain", txt), true);
  assert.equal(isAllowedFormUpload("list.csv", "text/csv", txt), true);
  assert.equal(isAllowedFormUpload("x.html", "text/html", txt), false);
  assert.equal(isAllowedFormUpload("x.svg", "image/svg+xml", txt), false);
  assert.equal(isAllowedFormUpload("x.txt", "text/html", txt), false);
  assert.equal(isAllowedFormUpload("x.txt", "text/plain", new TextEncoder().encode("<!DOCTYPE html><script>")), false);
  assert.equal(isAllowedFormUpload("x.txt", "text/plain", new TextEncoder().encode("  <svg onload=x>")), false);
  assert.equal(isAllowedFormUpload("setup.exe", "application/octet-stream", new TextEncoder().encode("MZ")), false);
  assert.equal(isAllowedFormUpload("a.pdf", "application/octet-stream", new TextEncoder().encode("MZ\x90")), false);
  assert.equal(isAllowedFormUpload("noext", "text/plain", txt), false);
});

test("form URLs: http, https, mailto only; person fields stay off public forms", () => {
  assert.equal(cleanFormUrl("https://acme.test/x"), "https://acme.test/x");
  assert.equal(cleanFormUrl("mailto:a@b.co"), "mailto:a@b.co");
  assert.equal(cleanFormUrl("acme.test"), "https://acme.test");
  assert.equal(cleanFormUrl("javascript:alert(1)"), null);
  assert.equal(cleanFormUrl("data:text/html,x"), null);
  assert.equal(isFormEligibleProp({ type: "person" }), false);

  const props: Prop[] = [mk({ id: "t", name: "Name", type: "title" }), mk({ id: "u", name: "Site", type: "url" }), mk({ id: "p", name: "Owner", type: "person" })];
  const fields = [{ propId: "t" }, { propId: "u" }, { propId: "p" }];
  const bad = buildFormRowPayload({ fields, props, submitted: { t: "A", u: "javascript:alert(1)" }, uploadedFiles: {}, todayISO: "2026-12-15" });
  assert.equal(bad.ok, false);
  const good = buildFormRowPayload({ fields, props, submitted: { t: "x".repeat(900), u: "acme.test", p: ["someone"] }, uploadedFiles: {}, todayISO: "2026-12-15" });
  assert.ok(good.ok);
  if (good.ok) {
    assert.equal(good.title.length, 500);
    assert.equal(good.cells.u, "https://acme.test");
    assert.equal(good.cells.p, undefined);
  }
});

test("hidden pre-fills saved as option labels map to option ids (any case); ids pass through; unknown labels still fail", () => {
  const opt = (id: string, name: string) => ({ id, name, color: "gray" as const });
  const props: Prop[] = [
    mk({ id: "s", name: "Priority", type: "select", options: [opt("o1", "High"), opt("o2", "Low")] }),
    mk({ id: "st", name: "Stage", type: "status", options: [opt("n", "Not started")] }),
    mk({ id: "m", name: "Tags", type: "multi_select", options: [opt("a", "Alpha"), opt("b", "Beta")] }),
  ];
  const run = (s: unknown, st: unknown, m: unknown) =>
    buildFormRowPayload({ fields: [{ propId: "s", hidden: true, defaultValue: s }, { propId: "st", hidden: true, defaultValue: st }, { propId: "m", hidden: true, defaultValue: m }], props, submitted: {}, uploadedFiles: {}, todayISO: "2026-12-15" });
  assert.deepEqual(run("high", " not STARTED ", "alpha, Beta"), { ok: true, title: "", cells: { s: "o1", st: "n", m: ["a", "b"] } });
  assert.deepEqual(run("o2", "n", ["b", "ALPHA"]), { ok: true, title: "", cells: { s: "o2", st: "n", m: ["b", "a"] } });
  assert.deepEqual(run(undefined, undefined, "a"), { ok: true, title: "", cells: { m: ["a"] } });
  assert.equal(run("Medium", undefined, undefined).ok, false);
});

import { FORM_CLOSED, FORM_MIN_FILL_MS, formIsOpen, httpsUrl, isSpamAnswer } from "./forms";

test("PBS-7.2 TB-11 form is open only while status, date, limit and table allow", () => {
  const f = { status: "open", acceptUntil: null, maxSubmissions: null, submissionsCount: 0 };
  const now = new Date("2026-06-01T10:00:00Z");
  assert.equal(formIsOpen(f, { now }), true);
  assert.equal(formIsOpen({ ...f, status: "draft" }, { now }), false);
  assert.equal(formIsOpen({ ...f, status: "closed" }, { now }), false);
  assert.equal(formIsOpen({ ...f, acceptUntil: new Date("2026-06-01T09:59:00Z") }, { now }), false, "closes on its date");
  assert.equal(formIsOpen({ ...f, acceptUntil: new Date("2026-06-02T00:00:00Z") }, { now }), true);
  assert.equal(formIsOpen({ ...f, maxSubmissions: 3, submissionsCount: 3 }, { now }), false, "closes after N answers");
  assert.equal(formIsOpen({ ...f, maxSubmissions: 3, submissionsCount: 2 }, { now }), true);
  assert.equal(formIsOpen(f, { now, tableDeleted: true }), false, "table in Trash");
  assert.equal(FORM_CLOSED, "This form is no longer taking answers.");
});

test("PBS-7.2 TB-11 redirect is https only, notify list at most 20, person questions on members forms only", () => {
  assert.equal(httpsUrl.safeParse("https://example.com/thanks").success, true);
  for (const bad of ["http://example.com", "javascript:alert(1)", "example.com", "//x.com"]) assert.equal(httpsUrl.safeParse(bad).success, false, bad);
  const base = { title: "T", thankYou: "ok", fields: [] };
  const id = () => crypto.randomUUID();
  assert.equal(formUpdateSchema.safeParse({ ...base, notifyUserIds: Array.from({ length: 20 }, id) }).success, true);
  assert.equal(formUpdateSchema.safeParse({ ...base, notifyUserIds: Array.from({ length: 21 }, id) }).success, false);
  assert.equal(formUpdateSchema.safeParse({ ...base, name: "x".repeat(81) }).success, false);
  assert.equal(formUpdateSchema.safeParse({ ...base, submitLabel: "x".repeat(31) }).success, false);
  assert.equal(formUpdateSchema.safeParse({ ...base, maxSubmissions: 0 }).success, false);
  assert.equal(isFormEligibleProp({ type: "person" }), false);
  assert.equal(isFormEligibleProp({ type: "person" }, "members"), true);
  for (const t of ["relation", "rollup", "formula", "created_time"] as const) assert.equal(isFormEligibleProp({ type: t }, "members"), false, t);
  for (const t of ["text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "files"] as const) assert.equal(isFormEligibleProp({ type: t }), true, t);
});

test("PBS-7.2 TB-11 spam: honeypot, or an answer under 3 seconds after the page loaded", () => {
  const now = 1_000_000;
  assert.equal(isSpamAnswer("", now - FORM_MIN_FILL_MS - 1, now), false);
  assert.equal(isSpamAnswer("bot", now - 60_000, now), true);
  assert.equal(isSpamAnswer("", now - 2000, now), true);
  assert.equal(isSpamAnswer("", Number.NaN, now), true);
});

test("nextOpening: same India wall time on the next day, week or month; none without a repeat", () => {
  const at = new Date("2026-01-31T10:00:00+05:30");
  const after = new Date("2026-01-31T10:00:01+05:30");
  assert.equal(nextOpening(at, null, after), null);
  assert.equal(nextOpening(at, "daily", after)?.toISOString(), new Date("2026-02-01T10:00:00+05:30").toISOString());
  assert.equal(nextOpening(at, "weekly", after)?.toISOString(), new Date("2026-02-07T10:00:00+05:30").toISOString());
  assert.equal(nextOpening(at, "monthly", after)?.toISOString(), new Date("2026-02-28T10:00:00+05:30").toISOString());
  assert.equal(nextOpening(at, "daily", new Date("2026-02-10T00:00:00+05:30"))?.toISOString(), new Date("2026-02-10T10:00:00+05:30").toISOString(), "skips past times after downtime");
});

test("public forms take at most the default upload limit; members keep the organisation's", () => {
  const org = { mb: 100, bytes: 100 * 1024 * 1024 };
  assert.deepEqual(formUploadLimit("public", org), { mb: 25, bytes: 25 * 1024 * 1024 });
  assert.deepEqual(formUploadLimit("members", org), org);
  assert.deepEqual(formUploadLimit("chosen", org), org);
  const small = { mb: 1, bytes: 1024 * 1024 };
  assert.deepEqual(formUploadLimit("public", small), small);
});

test("the byte budget counts what arrives, across readers, until each is released", async () => {
  const budget = byteBudget(10);
  const [a, b, idle] = [budget(), budget(), budget()];
  assert.equal(a.take(6), true);
  assert.equal(b.take(5), false, "past the budget");
  assert.equal(b.take(4), true);
  idle.release(); // took nothing, frees nothing
  assert.equal(budget().take(1), false);
  a.release();
  a.release(); // twice is once
  assert.equal(a.take(1), false, "nothing is counted after release");
  assert.equal(budget().take(6), true);

  const body = new Response(new Uint8Array(20)).body!;
  await assert.rejects(new Response(capStream(body, 100, byteBudget(10)().take)).arrayBuffer(), (e: unknown) => e instanceof BusyError || (e as { cause?: unknown }).cause instanceof BusyError);
});

test("nextOpening keeps the wall time of the workspace's zone across a clock change", () => {
  const next = (at: string, repeat: "daily" | "weekly") => nextOpening(new Date(at), repeat, new Date(at), "America/New_York")?.toISOString();
  assert.equal(next("2026-03-07T09:00:00-05:00", "daily"), "2026-03-08T13:00:00.000Z"); // clocks go forward on 8 March
  assert.equal(next("2026-10-31T09:00:00-04:00", "weekly"), "2026-11-07T14:00:00.000Z"); // and back on 1 November
  assert.equal(next("2026-03-07T02:30:00-05:00", "daily"), "2026-03-08T07:30:00.000Z"); // 02:30 doesn't exist: 03:30
});
