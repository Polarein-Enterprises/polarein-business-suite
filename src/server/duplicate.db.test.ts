/*
 * PBS-7.2.1 duplicating rows against Postgres (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/duplicate.db.test.ts). Everything runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { pages, users } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("against the database: a duplicated row takes the table's next row number; rows inside a duplicated table keep theirs", { skip }, async () => {
  const { db } = await import("./db");
  const { copyPageTree } = await import("./duplicate");
  await db
    .transaction(async (tx) => {
      const [me] = await tx.select({ id: users.id, ws: users.workspaceId }).from(users).limit(1);
      const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id };
      const [table] = await tx.insert(pages).values({ ...base, position: "a0", title: "ZZ duplicate rows", kind: "database" }).returning();
      const rows = await tx.insert(pages).values([1, 2].map((n) => ({ ...base, parentId: table.id, position: `a${n}`, title: `Row ${n}`, rowNumber: n }))).returning();

      // Twice in a row, as BulkBar's Duplicate does for each selected row.
      const a = await copyPageTree(tx, me.id, rows[0]);
      const b = await copyPageTree(tx, me.id, rows[1]);
      const num = async (id: string) => (await tx.select({ n: pages.rowNumber }).from(pages).where(eq(pages.id, id)))[0].n;
      assert.equal(await num(a), 3);
      assert.equal(await num(b), 4);

      // The whole table copied: its rows sit under the new table, so their numbers stay.
      const t2 = await copyPageTree(tx, me.id, table);
      const copied = await tx.select({ n: pages.rowNumber }).from(pages).where(eq(pages.parentId, t2)).orderBy(pages.rowNumber);
      assert.deepEqual(copied.map((r) => r.n), [1, 2, 3, 4]);
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
