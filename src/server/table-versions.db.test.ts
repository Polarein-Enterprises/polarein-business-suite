/*
 * Table history against Postgres (skipped without DATABASE_URL; run with
 * pnpm exec tsx --env-file=.env --test src/server/table-versions.db.test.ts). Runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { databaseProps, databaseViews, pages, rowLinks, tableVersions, users } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("restore brings back a deleted row and an edited cell, drops later rows and columns, and saves the current state first", { skip }, async () => {
  const { db } = await import("./db");
  const { saveVersion, restoreSnapshot, summarize } = await import("./table-versions");
  await db
    .transaction(async (tx) => {
      const [me] = await tx.select().from(users).where(eq(users.active, true)).limit(1);
      const [table] = await tx.insert(pages).values({ workspaceId: me.workspaceId, ownerId: me.id, title: "ZZ history", kind: "database", position: "a0", createdBy: me.id }).returning();
      const [col] = await tx.insert(databaseProps).values({ databasePageId: table.id, name: "ZZ Notes", type: "text", position: "a0" }).returning();
      const row = (title: string, n: number, v: string) => tx.insert(pages).values({ workspaceId: me.workspaceId, ownerId: me.id, parentId: table.id, title, props: { [col.id]: v }, position: `a${n}`, rowNumber: n, createdBy: me.id }).returning();
      const [r1] = await row("ZZ one", 1, "first");
      const [r2] = await row("ZZ two", 2, "second");
      await tx.insert(databaseViews).values({ databasePageId: table.id, name: "ZZ view", position: "a0", createdBy: me.id });

      const v1 = await saveVersion(tx, table, me.id, { auto: false, label: "ZZ v1" });
      const [saved] = await tx.select().from(tableVersions).where(eq(tableVersions.id, v1));
      assert.deepEqual([summarize(saved.snapshot as never).rows, summarize(saved.snapshot as never).columns], [2, ["ZZ Notes"]]);

      // Later: edit a cell, delete a row for good, add a row and a column, drop the view.
      await tx.update(pages).set({ props: { [col.id]: "changed" } }).where(eq(pages.id, r1.id));
      await tx.delete(pages).where(eq(pages.id, r2.id));
      const [r3] = await row("ZZ three", 3, "third");
      const [extra] = await tx.insert(databaseProps).values({ databasePageId: table.id, name: "ZZ Extra", type: "text", position: "a1" }).returning();
      await tx.delete(databaseViews).where(eq(databaseViews.databasePageId, table.id));

      const { before } = await restoreSnapshot(tx, table, saved.snapshot as never, me);

      const rows = await tx.select().from(pages).where(eq(pages.parentId, table.id));
      const byId = new Map(rows.map((r) => [r.id, r]));
      assert.equal((byId.get(r1.id)!.props as Record<string, string>)[col.id], "first", "edited cell is back");
      assert.ok(byId.get(r2.id) && !byId.get(r2.id)!.deletedAt, "deleted row is back");
      assert.equal(byId.get(r2.id)!.title, "ZZ two");
      assert.ok(byId.get(r3.id)!.deletedAt, "a row made later goes to Trash, not gone");
      assert.equal((await tx.select().from(databaseProps).where(eq(databaseProps.id, extra.id))).length, 0, "later column is gone");
      assert.equal((await tx.select().from(databaseViews).where(eq(databaseViews.databasePageId, table.id))).length, 1, "view is back");

      // The state before the restore is a version of its own, so the restore can be undone.
      const [pre] = await tx.select().from(tableVersions).where(and(eq(tableVersions.id, before), eq(tableVersions.databasePageId, table.id)));
      assert.equal(pre.label, "Before restore");
      assert.equal(summarize(pre.snapshot as never).rows, 2); // r1 and r3 alive then (r2 was already deleted)
      const undone = await restoreSnapshot(tx, table, pre.snapshot as never, me);
      const [again] = await tx.select().from(pages).where(eq(pages.id, r1.id));
      assert.equal((again.props as Record<string, string>)[col.id], "changed", "restoring the pre-restore version undoes the restore");
      assert.ok(undone);
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});

test("restore leaves a row that now lives elsewhere as it is, with its cells and links, and says how many", { skip }, async () => {
  const { db } = await import("./db");
  const { saveVersion, restoreSnapshot } = await import("./table-versions");
  await db
    .transaction(async (tx) => {
      const [me] = await tx.select().from(users).where(eq(users.active, true)).limit(1);
      const make = (title: string, extra: object = {}) => tx.insert(pages).values({ workspaceId: me.workspaceId, ownerId: me.id, title, position: "a0", createdBy: me.id, ...extra }).returning().then((r) => r[0]);
      const table = await make("ZZ history", { kind: "database" });
      const other = await make("ZZ other table", { kind: "database" });
      const home = await make("ZZ private page");
      const [col] = await tx.insert(databaseProps).values({ databasePageId: table.id, name: "ZZ Notes", type: "text", position: "a0" }).returning();
      const [link] = await tx.insert(databaseProps).values({ databasePageId: table.id, name: "ZZ Self", type: "relation", position: "a1", config: { relation: { databaseId: table.id, pairedPropId: null, limit: null } } }).returning();
      const row = (title: string, n: number) => make(title, { parentId: table.id, rowNumber: n, props: { [col.id]: `old ${title}` } });
      const [stays, moved, filed, gonePage, binned, gone] = [await row("ZZ stays", 1), await row("ZZ moved", 2), await row("ZZ filed", 3), await row("ZZ moved and binned", 4), await row("ZZ binned", 5), await row("ZZ gone", 6)];
      const tie = (from: string, to: string, position: string) => tx.insert(rowLinks).values({ propId: link.id, fromRowId: from, toRowId: to, position, createdBy: me.id });
      await tie(stays.id, moved.id, "a0");
      await tie(moved.id, stays.id, "a0");
      await tie(stays.id, binned.id, "a1");
      const v1 = await saveVersion(tx, table, me.id, { auto: false, label: "ZZ v1" });
      const [saved] = await tx.select().from(tableVersions).where(eq(tableVersions.id, v1));

      const now = (title: string) => ({ title: `${title} now`, props: { [col.id]: `new ${title}` } });
      await tx.update(pages).set({ parentId: home.id, ...now("moved") }).where(eq(pages.id, moved.id));
      await tx.update(pages).set({ parentId: other.id, ...now("filed") }).where(eq(pages.id, filed.id));
      await tx.update(pages).set({ parentId: home.id, deletedAt: new Date(), trashRootId: gonePage.id, ...now("trashed") }).where(eq(pages.id, gonePage.id));
      await tx.update(pages).set({ deletedAt: new Date(), trashRootId: binned.id, ...now("binned") }).where(eq(pages.id, binned.id));
      await tx.delete(pages).where(eq(pages.id, gone.id));
      // Changed since the version on the moved row: its link now points somewhere else.
      await tx.delete(rowLinks).where(and(eq(rowLinks.propId, link.id), eq(rowLinks.fromRowId, moved.id)));
      await tie(moved.id, binned.id, "a0");
      await tx.update(pages).set({ props: { [col.id]: "changed" } }).where(eq(pages.id, stays.id));

      const { left } = await restoreSnapshot(tx, table, saved.snapshot as never, me);

      const at = async (id: string) => (await tx.select().from(pages).where(eq(pages.id, id)))[0];
      for (const [r, word, parent] of [[moved, "moved", home.id], [filed, "filed", other.id], [gonePage, "trashed", home.id]] as const) {
        const got = await at(r.id);
        assert.deepEqual([got.parentId, got.title, (got.props as Record<string, string>)[col.id]], [parent, `${word} now`, `new ${word}`], `${word}: not written over`);
      }
      assert.ok((await at(gonePage.id)).deletedAt, "the moved row in Trash stays there");
      assert.equal(left, 3);
      assert.equal((await at(stays.id)).props![col.id as never], "old ZZ stays");
      assert.equal((await at(binned.id)).deletedAt, null, "a row binned in this table comes back");
      assert.equal((await at(binned.id)).title, "ZZ binned");
      assert.equal((await at(gone.id)).parentId, table.id, "a row deleted for good comes back from the version");
      const links = (await tx.select().from(rowLinks).where(eq(rowLinks.propId, link.id))).map((l) => `${l.fromRowId}>${l.toRowId}`).sort();
      assert.deepEqual(links, [`${moved.id}>${binned.id}`, `${stays.id}>${binned.id}`, `${stays.id}>${moved.id}`].sort(), "the moved row's own links, and links to it, are as they were before the restore");
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
