/*
 * R34-4 / R34-5: a button writes and tests only what its presser can see and open, and only the cells it names.
 * Workspaces "ZZ search A/B" (test-world), removed at the end. Run alone: pnpm exec tsx --env-file=.env --test src/server/button-hidden.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { pages } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const today = "2026-12-23";

test("buttons: hidden columns, closed rows, other people's edits", { skip, timeout: 240_000 }, async () => {
  const w = await makeWorld();
  const { db, owner, member } = w;
  try {
    const B = load<typeof import("./button-actions")>("button-actions");
    const D = load<typeof import("./database-actions")>("database-actions");
    const table = await w.mk({ title: "ZZ buttons", kind: "database" });
    await w.prop(table.id, "Name", "title");
    const stage = await w.prop(table.id, "Stage", "text", { position: "a1" });
    const note = await w.prop(table.id, "Note", "text", { position: "a2" });
    const fee = await w.prop(table.id, "Fee", "number", { position: "a3", hiddenFrom: ["member"] });
    const signed = await w.prop(table.id, "Votes", "vote", { position: "a4" });
    const one = await w.mk({ title: "ZZ one", parentId: table.id, rowNumber: 1, props: { [stage.id]: "new", [fee.id]: 700 } });
    const closed = await w.mk({ title: "ZZ closed", parentId: table.id, rowNumber: 2, teamspaceId: null, ownerId: owner.id, accessRestricted: true, props: { [stage.id]: "new" } });
    const props = async (id: string) => (await db.select().from(pages).where(eq(pages.id, id)))[0].props as Record<string, unknown>;
    as(member);
    const press = (actions: unknown[]) => B.runButtonActions({ actions, databaseId: table.id, today });

    const added = await press([{ type: "add_row", databaseId: table.id, title: "ZZ added", values: { [fee.id]: 1, [stage.id]: "added" } }]);
    assert.ok(added.ok, JSON.stringify(added));
    assert.deepEqual(await props(added.data.addedRowIds[0]), { [stage.id]: "added" }, "add_row leaves a hidden column alone");

    const written = await press([{ type: "edit_rows", rowIds: [one.id], values: { [fee.id]: 1, [note.id]: "pressed" } }]);
    assert.ok(written.ok, JSON.stringify(written));
    assert.deepEqual(await props(one.id), { [stage.id]: "new", [note.id]: "pressed", [fee.id]: 700 }, "edit_rows never writes a hidden column");

    const guessed = await press([{ type: "edit_rows", databaseId: table.id, filters: [{ propId: fee.id, op: "equals", value: "700" }], values: { [note.id]: "guessed" } }]);
    assert.equal(guessed.ok, false, "a filter on a hidden column answers nothing");
    assert.equal((await props(one.id))[note.id], "pressed");

    const swept = await press([{ type: "edit_rows", databaseId: table.id, filters: [{ propId: stage.id, op: "equals", value: "new" }], values: { [note.id]: "swept" } }]);
    assert.ok(swept.ok, JSON.stringify(swept));
    assert.deepEqual(swept.data.updatedRowIds, [one.id], "a row the person can't open is not among them");
    assert.equal((await props(closed.id))[note.id], undefined);
    const named = await press([{ type: "edit_rows", rowIds: [closed.id], values: { [note.id]: "named" } }]);
    assert.equal(named.ok && named.data.updatedRowIds.length > 0, false);
    assert.equal((await props(closed.id))[note.id], undefined);

    // A vote is the presser's own, as from the cell.
    const forged = await press([{ type: "edit_rows", rowIds: [one.id], values: { [signed.id]: [owner.id] } }]);
    assert.equal(forged.ok, false, "a button can't vote for somebody else");

    // Two people: one presses, one types in another cell of the same row. Neither edit is lost.
    for (let i = 0; i < 12; i++) {
      await Promise.all([press([{ type: "edit_rows", rowIds: [one.id], values: { [note.id]: `n${i}` } }]), D.setCell(one.id, stage.id, `s${i}`)]);
      const now = await props(one.id);
      assert.deepEqual([now[stage.id], now[note.id], now[fee.id]], [`s${i}`, `n${i}`, 700], `round ${i}`);
    }
  } finally {
    await w.cleanup();
  }
});
