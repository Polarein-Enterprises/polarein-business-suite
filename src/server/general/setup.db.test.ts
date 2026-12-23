/*
 * 7.8 GP-3: setup service, actions, first-owner claim and server checks. Runs on its own scratch database (pbs_78_setup, a
 * schema-only copy of DATABASE_URL, dropped afterwards), so the dev database's setup_state row is never touched. Google is a fake
 * fetch and email is log mode; nothing is sent. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/general/setup.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import postgres from "postgres";
import { copySchema } from "../test-support/copy-schema";
import { newSetupToken } from "@/lib/setup/token";

const base = process.env.DATABASE_URL;
const skip = !base;
const NAME = "pbs_78_setup";
const url = skip ? "" : Object.assign(new URL(base), { pathname: `/${NAME}` }).toString();
let admin: ReturnType<typeof postgres>;

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/${m}.ts`) as T;
const jar = new Map<string, string>();

before(async () => {
  if (skip) return;
  assert.ok(!base.includes(":5434"), "never against the live database");
  admin = postgres(base, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${NAME} with (force)`);
  await admin.unsafe(`create database ${NAME}`);
  copySchema(base, url);
  process.env.DATABASE_URL = url; // before anything loads src/server/db
  delete (globalThis as { sql?: unknown }).sql;
  Object.assign(process.env, { APP_SECRET: "z".repeat(32), APP_URL: "https://zz.example", GOOGLE_CLIENT_ID: "zz-client", GOOGLE_CLIENT_SECRET: "zz-secret" });
  delete process.env.PBS_DEV_AUTOLOGIN;
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  stub("next/headers", {
    cookies: async () => ({ get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined), set: (n: string, v: string) => void jar.set(n, v), delete: (n: string | { name: string }) => void jar.delete(typeof n === "string" ? n : n.name) }),
    headers: async () => new Headers(),
  });
  stub("next/navigation", { redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });
});
after(async () => {
  if (skip) return;
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  await admin.unsafe(`drop database if exists ${NAME} with (force)`);
  await admin.end();
});

const answer = (p: Promise<unknown>) => p.then((v) => v, (e: Error) => e.message);
const firm = { name: "ZZ Setup Firm", googleDomain: "@ZZ-Firm.example", timezone: "Asia/Kolkata", language: "en" };

test("setup from the printed token to the locked wizard", { skip, timeout: 180_000 }, async () => {
  const { db, schema } = load<typeof import("@/server/db")>("server/db/index");
  const S = load<typeof import("./setup")>("server/general/setup");
  const A = load<typeof import("../setup-actions")>("server/setup-actions");
  const G = load<typeof import("@/app/api/auth/google/callback/route")>("app/api/auth/google/callback/route");
  const state = async () => (await db.select().from(schema.setupState))[0];
  // What scripts/setup-token.ts does: store only the hash, end any lock.
  const issue = async () => {
    const { token, hash } = newSetupToken();
    const set = { setupTokenHash: hash, tokenFailures: 0, lockedUntil: null };
    await db.insert(schema.setupState).values(set).onConflictDoUpdate({ target: schema.setupState.singleton, set });
    return token;
  };
  const counts = async () => [(await db.select().from(schema.workspaces)).length, (await db.select().from(schema.users)).length];
  const callback = async (email: string, verified = true, name = "ZZ Owner") => {
    globalThis.fetch = (async (u: string | URL) =>
      String(u).includes("/tokeninfo")
        ? Response.json({ aud: "zz-client", iss: "accounts.google.com", email_verified: verified, exp: Date.now() / 1000 + 600, email, name })
        : Response.json({ id_token: "zz" })) as typeof fetch;
    jar.set("pbs_oauth", "s.v");
    return answer(G.GET(new Request("https://zz.example/api/auth/google/callback?state=s&code=c")));
  };

  // ---- A database that already has a workspace and no row: setup does not exist, and nothing is written. ----
  const [old] = await db.insert(schema.workspaces).values({ name: "ZZ Existing" }).returning();
  jar.set(S.SETUP_COOKIE, "junk");
  for (const call of [() => A.getSetupStatus(), () => A.verifySetupToken("x"), () => A.saveSetupStep("firm", firm), () => A.getSetupChecks(), () => A.runSetupCheck("google"), () => A.completeSetup()])
    assert.equal(await answer(call()), "NOT_FOUND");
  assert.equal(await state(), undefined, "reads write nothing");
  assert.equal(await callback("a@zz-firm.example"), "REDIRECT /login?e=no-workspace", "a junk setup cookie changes nothing");
  assert.deepEqual(await S.redeemSetupToken("x"), { ok: false, reason: "gone" });
  assert.equal((await state()).status, "complete", "a write path records it");
  await db.delete(schema.setupState);
  await db.delete(schema.workspaces);
  assert.ok(old.id);
  jar.clear();

  // ---- A new server: wrong tokens are counted and lock it. ----
  assert.deepEqual(await A.getSetupStatus(), { view: "token" });
  assert.equal(await answer(A.saveSetupStep("firm", firm)), "REDIRECT /setup", "no cookie yet");
  const token = await issue();
  await Promise.all(Array.from({ length: 10 }, () => A.verifySetupToken("nope")));
  assert.equal((await state()).tokenFailures, 10, "parallel guesses are all counted");
  assert.ok((await state()).lockedUntil! > new Date());
  assert.deepEqual(await A.verifySetupToken("nope"), { ok: false, error: "Too many wrong tries. Wait 15 minutes." });
  assert.equal(jar.has(S.SETUP_COOKIE), false);
  assert.deepEqual(await A.verifySetupToken(token), { ok: true }, "the right token is not locked out");
  jar.delete(S.SETUP_COOKIE);

  const fresh = await issue(); // a new token also ends the lock
  assert.deepEqual(await A.verifySetupToken(fresh), { ok: true });
  assert.equal((await state()).status, "in_progress");
  const cookie = jar.get(S.SETUP_COOKIE)!;

  // ---- Step 1, and claims that must not create anything. ----
  assert.equal(await callback("first@zz-firm.example"), "REDIRECT /setup?e=domain", "no domain saved yet");
  assert.deepEqual(await A.saveSetupStep("firm", { ...firm, googleDomain: "" }), { ok: false, error: "Enter a domain such as example.com" });
  assert.deepEqual(await A.saveSetupStep("email"), { ok: false, error: "That step can't be saved now." });
  assert.deepEqual(await A.saveSetupStep("firm", firm), { ok: true, step: "google" });
  assert.equal(await callback("first@other.example"), "REDIRECT /setup?e=domain");
  assert.equal(await callback("first@zz-firm.example", false), "REDIRECT /login?e=google", "unverified");
  assert.equal(await S.claimFirstAdmin({ email: "first@zz-firm.example" }, "9999999999999.forged"), "not_setup");
  jar.delete(S.SETUP_COOKIE);
  assert.equal(await callback("first@zz-firm.example"), "REDIRECT /login?e=no-workspace", "without the cookie: today's answer");
  assert.deepEqual(await counts(), [0, 0]);

  // ---- Two claim at once: one workspace, one owner. A failure inside the claim leaves nothing. ----
  await db.$client.unsafe("alter table audit_log add constraint zz_boom check (action <> 'setup.claimed')");
  await assert.rejects(S.claimFirstAdmin({ email: "first@zz-firm.example" }, cookie));
  assert.deepEqual([...(await counts()), (await state()).status], [0, 0, "in_progress"], "no half-made workspace");
  await db.$client.unsafe("alter table audit_log drop constraint zz_boom");
  const both = await Promise.all(["first", "second"].map((n) => S.claimFirstAdmin({ email: `${n}@zz-firm.example`, name: ` ZZ\u202e ${n} ` }, cookie)));
  assert.deepEqual([...both].sort(), ["claimed", "taken"]);
  assert.deepEqual(await counts(), [1, 1]);
  const [ws] = await db.select().from(schema.workspaces);
  const [owner] = await db.select().from(schema.users);
  assert.deepEqual([ws.name, ws.settings], ["ZZ Setup Firm", { "workspace.timezone": "Asia/Kolkata", "workspace.language": "en", "workspace.googleDomain": "zz-firm.example" }]);
  assert.deepEqual([owner.role, (await state()).status, (await state()).firstAdminId], ["owner", "workspace_created", owner.id]);
  assert.match(owner.name, /^ZZ (first|second)$/);

  // ---- Through the real callback: claim, signed in, cookie dropped. ----
  await db.$client.unsafe("truncate audit_log");
  await db.update(schema.setupState).set({ status: "in_progress", workspaceId: null, firstAdminId: null });
  await db.delete(schema.users);
  await db.delete(schema.workspaces);
  jar.set(S.SETUP_COOKIE, cookie);
  assert.equal(await callback("first@zz-firm.example"), "REDIRECT /");
  assert.equal(jar.has(S.SETUP_COOKIE), false);
  assert.ok(jar.has("pbs_session"));
  const session = jar.get("pbs_session")!;

  // ---- The other person's cookie is now useless; only the owner's session goes on. ----
  jar.clear();
  jar.set(S.SETUP_COOKIE, cookie);
  assert.equal(await answer(A.getSetupStatus()), "NOT_FOUND");
  assert.equal(await answer(A.completeSetup()), "NOT_FOUND");
  assert.equal(await callback("late@zz-firm.example"), "REDIRECT /setup?e=taken");
  assert.equal((await counts())[0], 1);
  jar.clear();
  jar.set("pbs_session", session);
  const view = await A.getSetupStatus();
  assert.ok(view.view === "wizard" && view.step === "email" && view.admin?.email === "first@zz-firm.example");
  assert.deepEqual(await A.saveSetupStep("email"), { ok: true, step: "teamspaces" });
  assert.deepEqual(await A.saveSetupStep("firm", firm), { ok: false, error: "That step can't be saved now." });

  // ---- Finish: needs the Google check, then everything is gone. ----
  delete process.env.GOOGLE_CLIENT_SECRET;
  assert.deepEqual(await A.runSetupCheck("google"), { id: "google", title: "Google sign-in", status: "failed", fix: "GOOGLE_CLIENT_SECRET is missing in the .env file." });
  assert.deepEqual(await A.completeSetup(), { ok: false, error: "Finish the Google check first." });
  process.env.GOOGLE_CLIENT_SECRET = "zz-secret";
  jar.set(S.SETUP_COOKIE, cookie);
  assert.equal(await answer(A.completeSetup()), "REDIRECT /");
  const done = await state();
  assert.deepEqual([done.status, done.setupTokenHash, jar.has(S.SETUP_COOKIE)], ["complete", null, false]);
  assert.ok(done.completedAt);
  jar.set(S.SETUP_COOKIE, cookie);
  for (const call of [() => A.getSetupStatus(), () => A.verifySetupToken(fresh), () => A.saveSetupStep("people"), () => A.getSetupChecks(), () => A.completeSetup()])
    assert.equal(await answer(call()), "NOT_FOUND");
  assert.equal(await S.claimFirstAdmin({ email: "x@zz-firm.example" }, cookie), "not_setup");
  await db.$client.unsafe("truncate audit_log");
  await db.delete(schema.users);
  await db.delete(schema.workspaces);
  assert.equal(await answer(A.getSetupStatus()), "NOT_FOUND", "stays shut even if the workspaces are purged");
});

test("server checks: fixed words only, timeouts, and no mail", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = load<typeof import("@/server/db")>("server/db/index");
  const C = load<typeof import("./checks")>("server/general/checks");
  const secretish = "zz-internal-host.docker.internal";
  const boom = async () => { throw new Error(`connect ECONNREFUSED ${secretish} password=hunter2`); };
  const status = async (...a: Parameters<typeof C.runCheck>) => (await C.runCheck(...a)).status;
  const env = { APP_URL: `https://${secretish}`, NEXT_PUBLIC_REALTIME_URL: `ws://${secretish}:1235`, APP_SECRET: "short", GOOGLE_CLIENT_ID: "zz-id-value", GOOGLE_CLIENT_SECRET: "zz-secret-value" };

  const all = await C.runChecks({ env, fetch: boom as typeof fetch, connect: boom, freeBytes: boom });
  assert.deepEqual(all.map((r) => r.id), ["google", "public_address", "realtime", "smtp", "push", "storage", "database", "worker"]);
  const text = JSON.stringify(all);
  for (const leak of [secretish, "hunter2", "ECONNREFUSED", "zz-id-value", "zz-secret-value"]) assert.ok(!text.includes(leak), leak);

  assert.equal(await status("google", { env: { ...env, APP_SECRET: "a".repeat(32) } }), "passed");
  assert.equal(await status("public_address", { env, fetch: (async () => Response.json({ ok: true })) as typeof fetch }), "passed");
  assert.equal(await status("public_address", { env, fetch: (async () => new Response(null, { status: 302, headers: { location: "http://x" } })) as typeof fetch }), "failed");
  assert.equal(await status("public_address", { env: { APP_URL: "http://zz.example" } }), "failed");
  assert.equal(await status("realtime", { env: {} }), "skipped");
  assert.equal(await status("realtime", { env, connect: async () => {} }), "passed");
  assert.deepEqual(await C.runCheck("realtime", { env, connect: () => new Promise(() => {}), timeoutMs: 20 }), { id: "realtime", title: "Live meeting connection", status: "failed", fix: "The check took too long." });
  assert.equal(await status("push", { env: {} }), "skipped");
  assert.equal(await status("storage", { freeBytes: async () => 1e12 }), "passed");
  assert.equal(await status("storage", { freeBytes: async () => 1 }), "failed");
  assert.equal(await status("database"), "passed");
  assert.equal(await status("worker"), "failed");
  await db.insert(schema.serviceHeartbeats).values({ name: "worker" });
  assert.equal(await status("worker"), "passed");

  const [ws] = await db.insert(schema.workspaces).values({ name: "ZZ Mail", settings: { email: { mode: "log" } } }).returning();
  const [u] = await db.insert(schema.users).values({ workspaceId: ws.id, email: "me@zz-firm.example", name: "ZZ Me", role: "owner" }).returning();
  assert.equal(await status("smtp"), "skipped", "no workspace yet");
  assert.equal(await status("smtp", { workspaceId: ws.id }), "skipped", "log mode");
  await db.update(schema.workspaces).set({ settings: { email: { mode: "smtp", smtp: { host: secretish, port: 587, secure: false, user: "", fromName: "ZZ", fromAddress: "a@zz-firm.example" } } } });
  assert.equal(await status("smtp", { workspaceId: ws.id }), "failed", "not tested");
  assert.equal((await db.select().from(schema.outbox)).length, 0, "a check sends nothing");
  await db.insert(schema.outbox).values({ workspaceId: ws.id, senderId: u.id, to: u.email, subject: "ZZ", html: "", text: "", status: "sent", itemRef: "test" });
  assert.equal(await status("smtp", { workspaceId: ws.id }), "passed");
  await db.insert(schema.auditLog).values({ workspaceId: ws.id, actorId: u.id, action: "email.settings", createdAt: new Date(Date.now() + 1000) });
  assert.equal(await status("smtp", { workspaceId: ws.id }), "failed", "changed since the test");
});

test("open sign-in: off by default, one organisation only, members only, removed people stay out", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = load<typeof import("@/server/db")>("server/db/index");
  const { joinOpenServer } = load<typeof import("../open-signin")>("server/open-signin");
  const G = load<typeof import("@/app/api/auth/google/callback/route")>("app/api/auth/google/callback/route");
  const google = (email: string, verified = true) => {
    globalThis.fetch = (async (u: string | URL) =>
      String(u).includes("/tokeninfo")
        ? Response.json({ aud: "zz-client", iss: "accounts.google.com", email_verified: verified, exp: Date.now() / 1000 + 600, email, name: "ZZ Visitor" })
        : Response.json({ id_token: "zz" })) as typeof fetch;
    jar.set("pbs_oauth", "s.v");
    return answer(G.GET(new Request("https://zz.example/api/auth/google/callback?state=s&code=c")));
  };
  const row = async (email: string) => (await db.select().from(schema.users)).find((u) => u.email === email);
  assert.equal((await db.select().from(schema.workspaces)).length, 1, "the first test leaves one organisation");
  assert.equal(await google("visitor@else.example"), "REDIRECT /login?e=no-workspace", "off unless set");
  process.env.PBS_OPEN_SIGNIN = "1";
  try {
    assert.equal(await google("visitor@else.example", false), "REDIRECT /login?e=google", "an unverified email never gets in");
    assert.equal(await row("visitor@else.example"), undefined);
    assert.equal(await google("visitor@else.example"), "REDIRECT /");
    assert.equal((await row("visitor@else.example"))?.role, "member");
    assert.equal(await google("visitor@else.example"), "REDIRECT /", "again: the same account");
    assert.equal((await db.select().from(schema.users)).filter((u) => u.email === "visitor@else.example").length, 1);
    const { eq } = req("drizzle-orm") as typeof import("drizzle-orm");
    await db.update(schema.users).set({ active: false, removedAt: new Date() }).where(eq(schema.users.email, "visitor@else.example"));
    assert.equal(await google("visitor@else.example"), "REDIRECT /login?e=removed");
    assert.equal(await joinOpenServer({ email: "visitor@else.example" }), false);
    const [second] = await db.insert(schema.workspaces).values({ name: "ZZ Second" }).returning();
    assert.equal(await google("third@else.example"), "REDIRECT /login?e=no-workspace", "two organisations: nobody is let in");
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, second.id));
  } finally {
    delete process.env.PBS_OPEN_SIGNIN;
  }
});
