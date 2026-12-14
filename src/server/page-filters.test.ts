import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, count, eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { pages, users } from "./db/schema";
import { realPage } from "./page-filters";

test("the page count leaves out table rows (children of a 'database' page) and Trash", () => {
  const sql = new PgDialect().sqlToQuery(realPage).sql;
  assert.match(sql, /"pages"\."deleted_at" is null/);
  assert.match(sql, /not exists \(select 1 from pages db where db\.id = "pages"\."parent_id" and db\.kind = 'database'\)/);
});

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

// Runs against Postgres when DATABASE_URL is set (pnpm tsx --env-file=.env --test ...); everything is rolled back.
test("against the database: a table with rows adds 1, a trashed page adds 0, a subpage adds 1", { skip: !process.env.DATABASE_URL }, async () => {
  const { db } = await import("./db");
  const rollback = new Error("rollback");
  await db
    .transaction(async (tx) => {
      const [me] = await tx.select({ id: users.id, ws: users.workspaceId }).from(users).limit(1);
      const mine = and(eq(pages.ownerId, me.id), eq(pages.workspaceId, me.ws), realPage);
      const n = async () => (await tx.select({ n: count() }).from(pages).where(mine))[0].n;
      const before = await n();
      const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
      const [doc] = await tx.insert(pages).values({ ...base, title: "test doc" }).returning({ id: pages.id });
      await tx.insert(pages).values({ ...base, parentId: doc.id, title: "test sub" });
      const [tbl] = await tx.insert(pages).values({ ...base, title: "test table", kind: "database", position: "a1" }).returning({ id: pages.id });
      await tx.insert(pages).values(Array.from({ length: 50 }, (_, i) => ({ ...base, parentId: tbl.id, title: `row ${i}`, rowNumber: i + 1 })));
      await tx.insert(pages).values({ ...base, title: "test trashed", deletedAt: new Date(), position: "a2" });
      assert.equal(await n(), before + 3);
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
