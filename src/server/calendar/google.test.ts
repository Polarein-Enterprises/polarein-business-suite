/* calendarFetch against stubs: no network, no clock, no database (token and mark helpers are injected). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKOFF_MS, calendarFetch, GoogleReconnect, GoogleUnavailable, MAX_TRIES } from "./google";

const ctx = { workspaceId: "w", userId: "u", email: "a@example.com" };
const res = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
function harness(statuses: (number | "throw")[]) {
  const calls: { url: string; auth: string | null }[] = [];
  const sleeps: number[] = [];
  let marked = 0;
  let i = 0;
  const deps = {
    fetch: (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      const s = statuses[Math.min(i++, statuses.length - 1)];
      if (s === "throw") throw new Error("socket hang up");
      return res(s);
    }) as typeof fetch,
    sleep: async (ms: number) => void sleeps.push(ms),
    token: async () => ({ ok: true as const, token: "tok" }),
    markReconnect: async () => void marked++,
  };
  return { deps, calls, sleeps, marked: () => marked };
}

test("a good answer comes straight back with the bearer token", async () => {
  const h = harness([200]);
  const r = await calendarFetch(ctx, "/users/me/calendarList", {}, h.deps);
  assert.equal(r.status, 200);
  assert.equal(h.calls[0].url, "https://www.googleapis.com/calendar/v3/users/me/calendarList");
  assert.equal(h.calls[0].auth, "Bearer tok");
  assert.deepEqual(h.sleeps, []);
});

test("429 then 503 back off 10 s and 30 s, then succeed", async () => {
  const h = harness([429, 503, 200]);
  assert.equal((await calendarFetch(ctx, "/x", {}, h.deps)).status, 200);
  assert.deepEqual(h.sleeps, [10_000, 30_000]);
  assert.equal(h.calls.length, 3);
});

test("a network error is retried like a 5xx", async () => {
  const h = harness(["throw", 200]);
  assert.equal((await calendarFetch(ctx, "/x", {}, h.deps)).status, 200);
  assert.deepEqual(h.sleeps, [10_000]);
});

test("gives up after 5 tries with GOOGLE_UNAVAILABLE, waiting 10 s, 30 s, 2 min, 10 min", async () => {
  const h = harness([500]);
  await assert.rejects(calendarFetch(ctx, "/x", {}, h.deps), (e: unknown) => e instanceof GoogleUnavailable && e.code === "GOOGLE_UNAVAILABLE");
  assert.equal(h.calls.length, MAX_TRIES);
  assert.equal(MAX_TRIES, 5);
  assert.deepEqual(h.sleeps, [...BACKOFF_MS]);
  assert.deepEqual(h.sleeps, [10_000, 30_000, 120_000, 600_000]);
});

test("401 marks the connection for reconnect, does not retry, throws GOOGLE_RECONNECT", async () => {
  const h = harness([401, 200]);
  await assert.rejects(calendarFetch(ctx, "/x", {}, h.deps), (e: unknown) => e instanceof GoogleReconnect && e.code === "GOOGLE_RECONNECT");
  assert.equal(h.marked(), 1);
  assert.equal(h.calls.length, 1);
});

test("other 4xx (412 conflict, 410 gone) come back for the caller to read, no retry", async () => {
  for (const s of [404, 409, 410, 412]) {
    const h = harness([s, 200]);
    assert.equal((await calendarFetch(ctx, "/x", {}, h.deps)).status, s);
    assert.equal(h.calls.length, 1);
  }
});

test("a missing or expired connection throws GOOGLE_RECONNECT without calling Google", async () => {
  const h = harness([200]);
  const deps = { ...h.deps, token: async () => ({ ok: false as const, reason: "needs_connection" as const, message: "Your Google connection expired. Connect Google again." }) };
  await assert.rejects(calendarFetch(ctx, "/x", {}, deps), GoogleReconnect);
  assert.equal(h.calls.length, 0);
});

test("json bodies are sent as JSON", async () => {
  let seen: RequestInit | undefined;
  const deps = { ...harness([200]).deps, fetch: (async (_u: string | URL, init?: RequestInit) => ((seen = init), res(200))) as typeof fetch };
  await calendarFetch(ctx, "/calendars/primary/events", { method: "POST", json: { summary: "ZZ" } }, deps);
  assert.equal(seen?.body, '{"summary":"ZZ"}');
  assert.equal(new Headers(seen?.headers).get("content-type"), "application/json");
});
