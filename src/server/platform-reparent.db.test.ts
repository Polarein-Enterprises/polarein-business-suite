/*
 * A page that gets a new parent takes that parent's home, read after the locks, and nothing lands under a page in Trash
 * (skipped without DATABASE_URL; run alone). The "held lock" cases change the page while an action waits for the lock.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import postgres from "postgres";
import { load, me } from "./platform-test-env.test";
import { purgeAuditLog } from "./test-support/purge-audit";
import { pages } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("moving, pasting and adding under a page: the home is the one the parent has at commit", { skip, timeout: 120_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const A = load<typeof import("./actions")>("actions");
  const L = load<typeof import("./linked-view-actions")>("linked-view-actions");
  const D = load<typeof import("./database-actions")>("database-actions");
  const w = await makeWorld("reparent");
  me.user = w.root;
  const get = async (id: string) => (await w.db.select().from(pages).where(eq(pages.id, id)))[0];
  const homes = async (...ids: string[]) => (await w.db.select({ t: pages.teamspaceId, o: pages.ownerId }).from(pages).where(inArray(pages.id, ids))).map((r) => `${r.t}/${r.o}`);
  const mine = { teamspaceId: null, ownerId: w.root.id };
  const other = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
  /** Runs `change` after `action` has read its pages and is waiting for the row lock. */
  async function whileWaiting<T>(action: () => Promise<T>, change: (q: postgres.TransactionSql) => Promise<unknown>): Promise<T> {
    let done!: Promise<T>;
    await other.begin(async (q) => {
      await q`select pg_advisory_xact_lock(hashtextextended(${`table-rows:${w.A.id}`}, 0))`;
      done = action();
      for (let i = 0; ; i++) {
        const [{ n }] = await other<{ n: number }[]>`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`;
        if (n) break;
        assert.ok(i < 500, "the action never waited for the row lock");
        await new Promise((r) => setTimeout(r, 10));
      }
      await change(q);
    });
    return done;
  }
  const toPrivate = (id: string) => (q: postgres.TransactionSql) => q`update pages set teamspace_id = null, owner_id = ${w.root.id} where id = ${id}`;
  const trash = (id: string) => (q: postgres.TransactionSql) => q`update pages set deleted_at = now() where id = ${id}`;
  try {
    // P1: an inline table cut from a teamspace page and pasted in a private one takes its rows (and their subpages) along.
    const from = await w.page({ title: "ZZ from" });
    const table = await w.page({ kind: "database", title: "ZZ inline", parentId: from.id, props: { inline: true, block: "b0" } });
    const row = await w.page({ parentId: table.id, title: "ZZ row" });
    const under = await w.page({ parentId: row.id, title: "ZZ under the row" });
    const host = await w.page({ title: "ZZ private", ...mine });
    const claim = await L.claimInlineDatabase({ databaseId: table.id, hostPageId: host.id, blockId: "b1", original: false });
    assert.ok(claim.ok, JSON.stringify(claim));
    assert.deepEqual(await homes(table.id, row.id, under.id), Array(3).fill(`null/${w.root.id}`), "nothing stays readable in the old teamspace");

    // P2a: the target moves to a private space meanwhile: nothing is moved on the old answer.
    const a = await w.page({ title: "ZZ a" });
    const b = await w.page({ title: "ZZ b" });
    const r1 = await whileWaiting(() => A.movePage({ pageId: a.id, parentId: b.id, teamspaceId: null }), toPrivate(b.id));
    assert.equal(r1.ok, false);
    assert.deepEqual([(await get(a.id)).parentId, (await get(a.id)).teamspaceId], [null, w.ts.id]);
    // P2b: the target goes to Trash.
    const c = await w.page({ title: "ZZ c" });
    const r2 = await whileWaiting(() => A.movePage({ pageId: a.id, parentId: c.id, teamspaceId: null }), trash(c.id));
    assert.equal(r2.ok, false);
    assert.equal((await get(a.id)).parentId, null);
    // P2c: the page itself goes to Trash.
    const d = await w.page({ title: "ZZ d" });
    const e = await w.page({ title: "ZZ e" });
    const r3 = await whileWaiting(() => A.movePage({ pageId: d.id, parentId: e.id, teamspaceId: null }), trash(d.id));
    assert.equal(r3.ok, false);
    assert.equal((await get(d.id)).parentId, null);

    // Paste of a table block: the host goes to Trash meanwhile.
    const t2 = await w.page({ kind: "database", title: "ZZ t2", props: {} });
    const h2 = await w.page({ title: "ZZ h2" });
    const r4 = await whileWaiting(() => L.claimInlineDatabase({ databaseId: t2.id, hostPageId: h2.id, blockId: "b2", original: false }), trash(h2.id));
    assert.equal(r4.ok, false);
    assert.equal((await get(t2.id)).parentId, null);

    // New subpages, rows and copies: the parent moved or trashed meanwhile.
    const childless = async (id: string) => (await w.db.select({ n: sql<number>`count(*)::int` }).from(pages).where(eq(pages.parentId, id)))[0].n === 0;
    const p1 = await w.page({ title: "ZZ p1" });
    assert.equal((await whileWaiting(() => A.createPage({ parentId: p1.id }), trash(p1.id))).ok, false);
    const p2 = await w.page({ title: "ZZ p2" });
    assert.equal((await whileWaiting(() => A.createPage({ parentId: p2.id }), toPrivate(p2.id))).ok, false);
    const t3 = await w.page({ kind: "database", title: "ZZ t3", props: {} });
    assert.equal((await whileWaiting(() => D.addRow(t3.id), toPrivate(t3.id))).ok, false);
    assert.ok(await childless(p1.id) && (await childless(p2.id)) && (await childless(t3.id)));
    const orig = await w.page({ title: "ZZ orig" });
    assert.equal((await whileWaiting(() => A.duplicatePage(orig.id), toPrivate(orig.id))).ok, false);
    // And with nothing changing, they all still work.
    const ok = await A.createPage({ parentId: p2.id });
    assert.ok(ok.ok, JSON.stringify(ok));
    assert.equal((await get(ok.data as string)).ownerId, w.root.id);
  } finally {
    await other.end();
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});
