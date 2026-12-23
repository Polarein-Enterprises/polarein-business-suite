/*
 * What the places that open a page body outside the page itself (row peek, synced block) are told about its lock.
 * Own workspaces "ZZ search A/B". Run alone: pnpm exec tsx --env-file=.env --test src/server/page-lock.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("a locked row page and synced block say so; no access, no answer", { skip: !process.env.DATABASE_URL, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  const { getPageLock } = load<typeof import("./page-tools")>("page-tools");
  const { getSyncedInfo } = load<typeof import("./synced-actions")>("synced-actions");
  try {
    const table = await w.mk({ title: "ZZ rows", kind: "database" });
    const locked = await w.mk({ title: "ZZ locked", parentId: table.id, pageOptions: { locked: true } });
    const open = await w.mk({ title: "ZZ open", parentId: table.id });
    const synced = await w.mk({ title: "ZZ synced", kind: "synced", pageOptions: { locked: true } });
    as(w.member);
    assert.deepEqual(await getPageLock(locked.id), { ok: true, data: true });
    assert.deepEqual(await getPageLock(open.id), { ok: true, data: false });
    const info = await getSyncedInfo(synced.id);
    assert.equal(info.ok && info.data.locked, true);
    as(w.guest);
    assert.equal((await getPageLock(locked.id)).ok, false);
  } finally {
    await w.cleanup();
  }
});
