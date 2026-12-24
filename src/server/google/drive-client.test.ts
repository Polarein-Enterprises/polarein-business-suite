/*
 * 7.5 Drive client against a fake Drive (no network, no database for these): the permission check, the retry timings, one door
 * for Google, and rule 2 of the PRD: PBS never reads or changes Google sharing. Run: pnpm exec tsx --test src/server/google/drive-client.test.ts
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { DRIVE_BACKOFF_MS, DriveError, driveRequest, resetDriveLimiter } from "./drive-client";
import { asPerson, fakeDrive } from "./_fake-drive";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
beforeEach(() => resetDriveLimiter());
const ctx = { workspaceId: "w", userId: "u1", email: "a@example.com" };
const VIEW = ["https://www.googleapis.com/auth/drive.readonly"];

test("the person's own token goes out, with supportsAllDrives, and nothing else is added", async () => {
  const d = fakeDrive();
  d.add({ id: "f1", name: "One", acl: ["tok-a"] });
  const r = await driveRequest(ctx, "/files/f1", { query: { fields: "id,name" } }, asPerson(d, "tok-a"));
  assert.equal(r.status, 200);
  assert.equal(d.seen[0].auth, "Bearer tok-a");
  assert.match(d.seen[0].url, /supportsAllDrives=true/);
  assert.match(d.seen[0].url, /fields=id%2Cname/);
});

test("no Drive connection: NOT_CONNECTED; needs a reconnect: NEEDS_RECONNECT; no calls reach Google", async () => {
  const d = fakeDrive();
  const code = async (scopes: "broken" | null) => (await driveRequest(ctx, "/files/x", {}, { ...asPerson(d, "t"), scopes: async () => scopes }).catch((e: DriveError) => e)) as DriveError;
  assert.equal((await code(null)).code, "NOT_CONNECTED");
  assert.equal((await code("broken")).code, "NEEDS_RECONNECT");
  assert.equal(d.seen.length, 0);
});

test("viewing needs drive.readonly (or drive); saving needs drive; SCOPE_MISSING names which", async () => {
  const d = fakeDrive();
  d.add({ id: "f1", name: "One" });
  const none = (await driveRequest(ctx, "/files/f1", {}, asPerson(d, "t", ["openid"])).catch((e: DriveError) => e)) as DriveError;
  assert.deepEqual([none.code, none.missing], ["SCOPE_MISSING", "view"]);
  assert.equal((await driveRequest(ctx, "/files/f1", {}, asPerson(d, "t", VIEW))).status, 200);
  const save = (await driveRequest(ctx, "/files", { method: "POST", need: "save", json: {} }, asPerson(d, "t", VIEW)).catch((e: DriveError) => e)) as DriveError;
  assert.deepEqual([save.code, save.missing], ["SCOPE_MISSING", "save"]);
  assert.equal(d.seen.length, 1); // only the one allowed call went out
});

test("429 and 5xx retry after 0.5, 1.5 and 4.5 s (plus jitter), then GOOGLE_UNAVAILABLE", async () => {
  const sleeps: number[] = [];
  let calls = 0;
  const fetch503 = (async () => (calls++, new Response("{}", { status: 503 }))) as unknown as typeof fetch;
  const deps = { ...asPerson(fakeDrive(), "t"), fetch: fetch503, sleep: async (ms: number) => void sleeps.push(ms) };
  const e = (await driveRequest(ctx, "/files/x", {}, deps).catch((x: DriveError) => x)) as DriveError;
  assert.equal(e.code, "GOOGLE_UNAVAILABLE");
  assert.equal(calls, 4);
  assert.deepEqual(sleeps.length, 3);
  sleeps.forEach((ms, i) => assert.ok(ms >= DRIVE_BACKOFF_MS[i] && ms < DRIVE_BACKOFF_MS[i] + 250, `${ms} for try ${i}`));
  // a 429 then success returns the success
  let n = 0;
  const flaky = (async () => (n++ === 0 ? new Response("{}", { status: 429 }) : new Response('{"ok":true}', { status: 200 }))) as unknown as typeof fetch;
  assert.equal((await driveRequest(ctx, "/files/x", {}, { ...deps, fetch: flaky })).status, 200);
});

test("a 401 is a reconnect, never a retry loop", async () => {
  let calls = 0;
  let marked = 0;
  const f401 = (async () => (calls++, new Response("{}", { status: 401 }))) as unknown as typeof fetch;
  const e = (await driveRequest(ctx, "/files/x", {}, { ...asPerson(fakeDrive(), "t"), fetch: f401, markReconnect: async () => void marked++ }).catch((x: DriveError) => x)) as DriveError;
  assert.equal(e.code, "NEEDS_RECONNECT");
  assert.deepEqual([calls, marked], [1, 1]);
});

test("a 403 insufficientPermissions re-reads the grant and reports SCOPE_MISSING", async () => {
  const f403 = (async () => new Response(JSON.stringify({ error: { errors: [{ reason: "insufficientPermissions" }] } }), { status: 403 })) as unknown as typeof fetch;
  let reread = 0;
  const e = (await driveRequest(ctx, "/files/x", {}, { ...asPerson(fakeDrive(), "t"), fetch: f403, refreshScopes: async () => void reread++ }).catch((x: DriveError) => x)) as DriveError;
  assert.equal(e.code, "SCOPE_MISSING");
  assert.equal(reread, 1);
});

test("more than ten calls a second wait for the limiter", async () => {
  const d = fakeDrive();
  d.add({ id: "f1", name: "One" });
  const waits: number[] = [];
  const deps = { ...asPerson(d, "t"), sleep: async (ms: number) => void waits.push(ms) };
  await Promise.all(Array.from({ length: 12 }, () => driveRequest(ctx, "/files/f1", {}, deps)));
  assert.ok(waits.length >= 1, "calls 11 and 12 had to wait");
});

test("PBS never reads or changes Google sharing: the client refuses a permissions path", async () => {
  const d = fakeDrive();
  for (const p of ["/files/f1/permissions", "/files/f1/permissions/anyone", "https://www.googleapis.com/drive/v3/files/f1/permissions"]) await assert.rejects(driveRequest(ctx, p, { method: "POST", need: "save", json: {} }, asPerson(d, "t")), /never reads or changes Google sharing/);
  assert.equal(d.seen.length, 0);
});

test("E3: no source file in the repository calls a Drive permissions endpoint", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const bad = [/permissions\.(create|update|delete|list|get)\b/, /files\/[^\s'"`]*\/permissions\b/, /\/files\/\$\{[^}]*\}\/permissions/];
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (["node_modules", ".next", ".git", "docs", "uploads"].includes(name) || name.startsWith(".next-")) continue;
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs|js|sql)$/.test(name) && !/drive-client\.test\.ts$/.test(name)) {
        const text = readFileSync(p, "utf8");
        if (bad.some((re) => re.test(text))) hits.push(path.relative(root, p));
      }
    }
  };
  for (const d of ["src", "server", "scripts"]) walk(path.join(root, d));
  assert.deepEqual(hits, []);
});

test("lost: fail: a call that got no answer is not sent again; a busy answer still is", async () => {
  const { googleFetch } = await import("./fetch");
  let calls = 0;
  const run = (answer: () => Response) => googleFetch({ workspaceId: "w", userId: "u", email: "zz@example.com" }, "https://www.googleapis.com/x", { method: "POST", lost: "fail" }, { fetch: (async () => (calls++, answer())) as unknown as typeof fetch, sleep: async () => {}, token: async () => ({ ok: true as const, token: "t" }) }, { backoffMs: [1, 1], unavailable: () => new Error("unavailable"), reconnect: () => new Error("reconnect") });
  await assert.rejects(run(() => { throw new TypeError("socket"); }), /unavailable/);
  assert.equal(calls, 1);
  calls = 0;
  assert.equal((await run(() => new Response("{}", { status: calls === 1 ? 503 : 200 }))).status, 200);
  assert.equal(calls, 2);
});

test("a try that times out doesn't take the next ones with it: every try has its own clock", async () => {
  const { googleFetch } = await import("./fetch");
  const signals: AbortSignal[] = [];
  const f = (async (_u: string, init: RequestInit) => {
    signals.push(init.signal!);
    if (signals.length === 1) await new Promise((_, no) => init.signal!.addEventListener("abort", () => no(new Error("timeout"))));
    init.signal!.throwIfAborted();
    return new Response("{}");
  }) as unknown as typeof fetch;
  const keep = setTimeout(() => {}, 1000); // AbortSignal.timeout doesn't hold the process open
  const r = await googleFetch({ workspaceId: "w", userId: "u", email: "zz@example.com" }, "https://www.googleapis.com/x", { timeoutMs: 20 }, { fetch: f, sleep: async () => {}, token: async () => ({ ok: true as const, token: "t" }) }, { backoffMs: [1], unavailable: () => new Error("unavailable"), reconnect: () => new Error("reconnect") });
  clearTimeout(keep);
  assert.equal(r.status, 200);
  assert.equal(signals.length, 2);
});
