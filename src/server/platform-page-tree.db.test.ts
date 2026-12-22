/*
 * Moving, trashing and restoring pages against Postgres (skipped without DATABASE_URL; run alone):
 * no loops in the tree, Restore never loses a page's place, a restore is picked up again by search, and creators follow.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { load, me } from "./platform-test-env.test";
import { purgeAuditLog } from "./test-support/purge-audit";
import { follows, pages } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("page tree: no loops, restore keeps the place, creators follow", { skip, timeout: 90_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const A = load<typeof import("./actions")>("actions");
  const L = load<typeof import("./linked-view-actions")>("linked-view-actions");
  const w = await makeWorld("tree");
  me.user = w.root;
  const get = async (id: string) => (await w.db.select().from(pages).where(eq(pages.id, id)))[0];
  const move = (pageId: string, parentId: string | null) => A.movePage({ pageId, parentId, teamspaceId: parentId ? null : w.ts.id });
  try {
    // Two moves at once must not close a loop.
    for (let i = 0; i < 6; i++) {
      const a = await w.page({ title: "ZZ a" });
      const b = await w.page({ title: "ZZ b" });
      const r = await Promise.all([move(a.id, b.id), move(b.id, a.id)]);
      assert.equal(r.filter((x) => x.ok).length, 1, "exactly one of the two opposite moves wins");
    }
    // A table block pasted into the table's own row must not put the table under itself.
    const table = await w.page({ kind: "database", title: "ZZ table", props: {} });
    const row = await w.page({ parentId: table.id, title: "ZZ row" });
    const claim = await L.claimInlineDatabase({ databaseId: table.id, hostPageId: row.id, blockId: "b1", original: false });
    assert.equal(claim.ok, false);
    assert.notEqual((await get(table.id)).parentId, row.id);

    // A loop already in the data still ends every walk over it.
    const x = await w.page({ title: "ZZ x" });
    const y = await w.page({ title: "ZZ y", parentId: x.id });
    await w.db.update(pages).set({ parentId: y.id }).where(eq(pages.id, x.id));
    await w.db.execute(sql`set statement_timeout = 8000`);
    assert.equal((await A.trashPage(x.id)).ok, true);
    assert.equal((await A.deletePageForever(x.id)).ok, true);

    // A page in Trash can't be moved, and a page can't be turned into a row by moving it.
    const gone = await w.page({ title: "ZZ gone" });
    await A.trashPage(gone.id);
    assert.equal((await move(gone.id, null)).ok, false);
    const stray = await w.page({ title: "ZZ stray" });
    assert.equal((await move(stray.id, table.id)).ok, false);
    assert.equal((await move(row.id, table.id)).ok, true, "a row can still be reordered in its table");

    // Restore on a subpage brings back the whole entry, in place, and marks it changed.
    const parent = await w.page({ title: "ZZ parent" });
    const child = await w.page({ title: "ZZ child", parentId: parent.id });
    await A.trashPage(parent.id);
    const before = (await get(child.id)).updatedAt;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await A.restorePage(child.id)).ok, true);
    assert.equal((await get(child.id)).parentId, parent.id);
    assert.equal((await get(child.id)).deletedAt, null);
    assert.equal((await get(parent.id)).deletedAt, null);
    assert.ok((await get(child.id)).updatedAt > before, "search picks restored pages up by updated_at");

    // A row waits for its table, whether it went to Trash by itself or with the table.
    const t2 = await w.page({ kind: "database", title: "ZZ t2", props: {} });
    const own = await w.page({ parentId: t2.id, title: "ZZ own entry" });
    const withTable = await w.page({ parentId: t2.id, title: "ZZ with table" });
    await A.trashPage(own.id);
    await A.trashPage(t2.id);
    for (const r of [own, withTable]) {
      const res = await A.restorePage(r.id);
      assert.deepEqual([res.ok, !res.ok && res.error], [false, "Restore the table first."]);
      assert.equal((await get(r.id)).parentId, t2.id);
      assert.ok((await get(r.id)).deletedAt);
    }
    assert.equal((await A.restorePage(t2.id)).ok, true);
    assert.equal((await A.restorePage(own.id)).ok, true);
    assert.equal((await get(own.id)).parentId, t2.id);

    // Whoever starts a page follows it.
    me.user = w.alice;
    const made = await A.createPage({ teamspaceId: w.ts.id, title: "ZZ mine" });
    assert.ok(made.ok);
    const [f] = await w.db.select().from(follows).where(and(eq(follows.userId, w.alice.id), eq(follows.pageId, made.data as string)));
    assert.equal(f?.reason, "creator");
  } finally {
    await w.db.execute(sql`set statement_timeout = 0`);
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});
