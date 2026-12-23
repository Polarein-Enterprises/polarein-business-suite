/*
 * 7.9: a phone column as writeRow's key matches however the number is typed (src/lib/phone.ts). Skipped without DATABASE_URL; run
 * alone: pnpm exec tsx --env-file=.env --test src/server/automations/rows-phone.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { pages } from "../db/schema";
import { load, makeWorld } from "../search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("7.9 writeRow matches a phone key however it is typed", { skip: !process.env.DATABASE_URL }, async () => {
  const w = await makeWorld();
  const R = load<typeof import("./rows")>("automations/rows");
  try {
    const table = await w.mk({ title: "ZZ callers", kind: "database" });
    const phone = await w.prop(table.id, "Phone", "phone");
    const write = (value: string, title: string) => R.writeRow({ workspaceId: w.A.id, tableId: table.id, actorId: w.owner.id, source: { kind: "webhook", id: table.id, label: "ZZ" }, title, values: {}, key: { propId: phone.id, value } });

    const first = await write("+91 98765 43210", "ZZ one");
    assert.ok(first.created);
    for (const typed of ["098765 43210", "9876543210", "+91-98765-43210", "+91 (0) 98765 43210"]) assert.deepEqual(await write(typed, "ZZ again"), { rowId: first.rowId, created: false }, typed);
    assert.equal(await R.findRowByKey(w.A.id, table.id, phone.id, "(0) 98765 43210"), first.rowId);
    assert.ok((await write("+44 98765 43210", "ZZ abroad")).created, "another country's number");
    // Too short to be anyone's number: the text itself, as before.
    const short = await write("12345", "ZZ desk");
    assert.equal((await write("12345", "ZZ desk")).rowId, short.rowId);

    // Two calls at once, one number typed two ways: one row.
    const both = await Promise.all([write("+91 91111 22222", "ZZ a"), write("91111 22222", "ZZ b")]);
    assert.equal(both[0].rowId, both[1].rowId);
    assert.equal((await w.db.select().from(pages).where(and(eq(pages.parentId, table.id)))).length, 4);
  } finally {
    await w.cleanup().catch(() => undefined);
  }
});
