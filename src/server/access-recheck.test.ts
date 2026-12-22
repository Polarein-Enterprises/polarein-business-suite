/*
 * Review round 6, W3: one queue and one runner for every access recheck, and a pass that stops moving is given up. A fake
 * database stands in; nothing connects anywhere.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { startAccessRecheck } from "../../server/access-recheck";

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const page = uid(999);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Everyone is removed (so every decision is "close"); lookups for `stuck` never answer. */
function world(stuck: string[] = [], delay = 5) {
  const stats = { now: 0, most: 0, queries: 0 };
  let announce: (id: string) => void = () => {};
  const sql = Object.assign(
    async (_s: TemplateStringsArray, ...args: unknown[]) => {
      stats.queries++;
      stats.most = Math.max(stats.most, ++stats.now);
      if (stuck.includes(args[0] as string)) await new Promise(() => {});
      await sleep(delay);
      stats.now--;
      return [{ role: "member", active: false, removed_at: null, workspace_id: page }];
    },
    { listen: async (_c: string, f: (id: string) => void) => void (announce = f) },
  );
  const closed = new Set<string>();
  const connections = new Map<never, unknown>();
  const add = (userId: string) => connections.set({ context: { userId, level: "edit" }, readOnly: false, close: () => void closed.add(userId) } as never, 1);
  const hp = { documents: new Map([[page, { connections }]]) };
  return { sql: sql as never, hp: hp as never, add, closed, stats, announce: (id: string) => announce(id) };
}

test("15 people announced together share one runner", { timeout: 30_000 }, async () => {
  const w = world();
  for (let i = 1; i <= 15; i++) w.add(uid(i));
  const timer = startAccessRecheck(w.sql, w.hp, 1_000_000);
  try {
    for (let i = 1; i <= 15; i++) w.announce(uid(i));
    await sleep(500);
    assert.equal(w.closed.size, 15);
    assert.ok(w.stats.most <= 4, `${w.stats.most} lookups at once`);
  } finally {
    clearInterval(timer);
  }
});

test("a short announced run doesn't let a second full pass start", { timeout: 30_000 }, async () => {
  const w = world([], 30);
  for (let i = 1; i <= 40; i++) w.add(uid(i));
  const timer = startAccessRecheck(w.sql, w.hp, 20);
  try {
    await sleep(60);
    w.announce(uid(1));
    await sleep(600);
    assert.ok(w.stats.most <= 4, `${w.stats.most} lookups at once`);
  } finally {
    clearInterval(timer);
  }
});

test("a query that never answers doesn't stop later passes", { timeout: 30_000 }, async () => {
  const w = world([uid(1)]);
  w.add(uid(1));
  w.add(uid(2));
  const errors: string[] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(" "));
  const timer = startAccessRecheck(w.sql, w.hp, 50, 100);
  try {
    await sleep(120);
    assert.ok(w.closed.has(uid(2)), "the others in the same pass are still decided");
    w.add(uid(3));
    await sleep(600);
    assert.ok(w.closed.has(uid(3)), "a later pass ran");
    assert.ok(!w.closed.has(uid(1)));
    assert.ok(errors.some((e) => /stalled/.test(e)), "counted as an error");
  } finally {
    clearInterval(timer);
    console.error = error;
  }
});
