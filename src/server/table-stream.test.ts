/*
 * 7.2.15 notify → listen path against Postgres (skipped without DATABASE_URL; run with pnpm tsx --env-file=.env --test ...).
 * Uses a random table id: recompute finds no columns or dependents there, so it writes nothing and only pings.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

const skip = !process.env.DATABASE_URL;
after(async () => {
  const g = globalThis as { sql?: { end: () => Promise<void> }; tableHub?: { pg: { end: () => Promise<void> } } };
  await Promise.all([g.sql?.end(), g.tableHub?.pg.end()]);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a committed write pings every subscriber once; a rolled-back one pings nobody", { skip }, async () => {
  const { db } = await import("./db");
  const { recompute } = await import("./table-engine");
  const { onTableChange } = await import("./table-stream");
  const id = randomUUID();
  const got = [0, 0];
  const offs = await Promise.all(got.map((_, i) => onTableChange(id, () => got[i]++)));
  const table = { id, workspaceId: randomUUID() };

  const t0 = performance.now();
  await db.transaction(async (tx) => {
    await recompute(tx, table, null);
    await recompute(tx, table, null); // repeats in one transaction fold into one ping
  });
  while (got.some((n) => !n) && performance.now() - t0 < 2000) await sleep(5);
  console.log(`commit → both subscribers: ${(performance.now() - t0).toFixed(1)} ms`);
  await sleep(100);
  assert.deepEqual(got, [1, 1]);

  await db.transaction(async (tx) => {
    await recompute(tx, table, null);
    tx.rollback();
  }).catch(() => {});
  offs[0]();
  await db.transaction((tx) => recompute(tx, table, null));
  await sleep(300);
  assert.deepEqual(got, [1, 2], "rollback sends nothing; an unsubscribed listener hears nothing");
  offs[1]();
});
