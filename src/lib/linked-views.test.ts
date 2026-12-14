import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, isNull } from "drizzle-orm";
import { defaultSpec, readViewSpec, validateViewSpec } from "@/lib/views/spec";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("linked view spec changes produce an independent spec object without mutating the source spec", () => {
  const props = [{ id: "status", name: "Status", type: "status" as const, options: [] }];
  const sourceSpec = validateViewSpec(defaultSpec(), props);
  const linkedCopy = readViewSpec(structuredClone(sourceSpec), props);
  const modified = validateViewSpec(
    { ...linkedCopy, filter: { op: "and", children: [{ propId: "status", op: "is", value: "done" }] } },
    props,
  );
  assert.equal(sourceSpec.filter.children.length, 0);
  assert.equal(modified.filter.children.length, 1);
});

test("against the database: a linked view's filters do not alter source table views", { skip: !process.env.DATABASE_URL }, async () => {
  const { db, schema } = await import("@/server/db");
  const { pages, databaseViews, users } = schema;
  const rollback = new Error("rollback");
  await db
    .transaction(async (tx) => {
      const [me] = await tx.select({ id: users.id, ws: users.workspaceId }).from(users).limit(1);
      const [host] = await tx.insert(pages).values({ workspaceId: me.ws, ownerId: me.id, createdBy: me.id, title: "ZZ host", position: "a0" }).returning({ id: pages.id });
      const [tbl] = await tx.insert(pages).values({ workspaceId: me.ws, ownerId: me.id, createdBy: me.id, title: "ZZ src", kind: "database", position: "a1" }).returning({ id: pages.id });
      const [srcView] = await tx
        .insert(databaseViews)
        .values({ databasePageId: tbl.id, name: "Source", spec: { type: "table", filter: { op: "and", children: [] } }, position: "a0", createdBy: me.id })
        .returning({ id: databaseViews.id, spec: databaseViews.spec });
      const [linked] = await tx
        .insert(databaseViews)
        .values({ databasePageId: tbl.id, hostPageId: host.id, hostBlockId: "blk-1", name: "Linked", spec: { type: "table", filter: { op: "and", children: [{ propId: "x", op: "is_empty" }] } }, position: "a0", createdBy: me.id })
        .returning({ id: databaseViews.id });

      const tabs = await tx.select().from(databaseViews).where(and(eq(databaseViews.databasePageId, tbl.id), isNull(databaseViews.hostPageId)));
      assert.equal(tabs.length, 1);
      assert.equal(tabs[0].id, srcView.id);
      assert.notEqual(linked.id, srcView.id);
      assert.deepEqual((tabs[0].spec as { filter: { children: unknown[] } }).filter.children, []);
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
