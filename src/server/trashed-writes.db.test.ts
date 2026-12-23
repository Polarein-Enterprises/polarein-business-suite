/*
 * R36 S-4: what is in Trash can't be changed until it is restored.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { defaultSpec } from "../lib/views/spec";
import { databaseViews, pages } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as unknown as { sql?: { end: () => Promise<void> } }).sql?.end());

test("S-4: views, verification, comments and reminders of a trashed page stay as they are", async (t) => {
  const w = await makeWorld();
  t.after(() => w.cleanup());
  const { db, owner } = w;
  as(owner);
  const V = load<typeof import("./view-actions")>("view-actions");
  const LV = load<typeof import("./linked-view-actions")>("linked-view-actions");
  const VA = load<typeof import("./verify-actions")>("verify-actions");
  const S = load<typeof import("./share-actions")>("share-actions");
  const RA = load<typeof import("./reminder-actions")>("reminder-actions");

  const gone = { deletedAt: new Date() };
  const table = await w.mk({ kind: "database" });
  await w.prop(table.id, "Name", "title");
  const due = await w.prop(table.id, "Due", "date", { position: "a1" });
  const row = await w.mk({ parentId: table.id, props: { [due.id]: { start: "2030-01-01" } } });
  const host = await w.mk({});
  const view = (more: object = {}) => db.insert(databaseViews).values({ databasePageId: table.id, name: "ZZ", spec: defaultSpec(), position: "a0", createdBy: owner.id, ...more }).returning().then((r) => r[0]!);
  const own = await view();
  const second = await view({ position: "a1" });
  const linked = await view({ hostPageId: host.id, hostBlockId: "zz-b" });

  const refused = async (p: Promise<{ ok: boolean; error?: string }>, what: string) => {
    const r = await p;
    assert.equal(r.ok, false, what);
    assert.match(r.error!, /Trash/, what);
  };
  const views = async () => (await db.select().from(databaseViews).where(eq(databaseViews.databasePageId, table.id))).map((v) => [v.id, v.name, v.position].join()).sort();
  const before = await views();
  // The linked view's page in Trash, the table not.
  await db.update(pages).set(gone).where(eq(pages.id, host.id));
  await refused(LV.updateLinkedView(linked.id, { name: "ZZ new" }), "a linked view on a trashed page");
  await refused(LV.addBlockView(linked.id, { type: "table", name: "ZZ more" }), "add");

  await db.update(pages).set(gone).where(eq(pages.id, table.id));
  await db.update(pages).set(gone).where(eq(pages.id, row.id));
  await refused(V.updateView(table.id, own.id, { name: "ZZ new" }), "updateView");
  await refused(V.moveView(own.id, second.id, null), "moveView");
  await refused(V.deleteView(own.id), "deleteView");
  await refused(LV.updateLinkedView(own.id, { name: "ZZ new" }), "updateLinkedView");
  await refused(LV.addBlockView(own.id, { type: "table", name: "ZZ more" }), "addBlockView");
  await refused(LV.duplicateBlockView(own.id), "duplicateBlockView");
  await refused(LV.deleteBlockView(own.id), "deleteBlockView");
  await refused(VA.setVerification(table.id, 7), "setVerification");
  await refused(S.commentOp(table.id, { op: "createThread", body: [] }), "commentOp");
  await refused(RA.setDateReminder(row.id, due.id, 0), "setDateReminder");
  assert.deepEqual(await views(), before);
  assert.equal((await db.select().from(pages).where(eq(pages.id, table.id)))[0]!.verifiedBy, null);
});
