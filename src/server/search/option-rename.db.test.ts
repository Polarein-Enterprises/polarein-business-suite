/*
 * R35-12: renaming a Select option leaves its rows for the search loop, so they are found by the new name without being edited.
 * Workspaces "ZZ search A/B" (test-world), removed at the end. Run alone: pnpm exec tsx --env-file=.env --test src/server/search/option-rename.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql } from "drizzle-orm";
import { as, load, makeWorld } from "./test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("a renamed option is found by its new name after the next pass, and the rename itself indexes nothing", { skip, timeout: 240_000 }, async () => {
  const w = await makeWorld();
  const { db, member } = w;
  try {
    const D = load<typeof import("../database-actions")>("database-actions");
    const { searchIndexPass } = load<typeof import("../../../server/search-index")>("../../server/search-index");
    const { indexPages } = load<typeof import("./index")>("search/index");
    const table = await w.mk({ title: "ZZ options", kind: "database" });
    await w.prop(table.id, "Name", "title");
    const pick = await w.prop(table.id, "Pick", "select", { position: "a1", options: [{ id: "o1", name: "Zzoldname", color: "gray" }] });
    const row = await w.mk({ title: "ZZ row", parentId: table.id, rowNumber: 1, props: { [pick.id]: "o1" } });
    await indexPages([row.id]);
    const found = async () => JSON.stringify(await db.execute(sql`select * from search_documents where entity_id = ${row.id}`));
    assert.ok((await found()).includes("Zzoldname"));
    as(member);
    const since = new Date(Date.now() - 1000);
    const done = await D.updateProp(pick.id, { options: [{ id: "o1", name: "Zznewname", color: "gray" }] });
    assert.ok(done.ok, JSON.stringify(done));
    assert.ok((await found()).includes("Zzoldname"), "not in the request");
    await searchIndexPass(since, 0);
    assert.ok((await found()).includes("Zznewname"), await found());
  } finally {
    await w.cleanup();
  }
});
