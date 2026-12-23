/*
 * R36 S-3: a locked page is read-only on screen, so none of the app's own actions write into it either.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { databaseViews, meetings, meetingSummaries, pages } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as unknown as { sql?: { end: () => Promise<void> } }).sql?.end());

test("S-3: the app doesn't write into a locked page", async (t) => {
  const written: string[] = [];
  const req = createRequire(`${process.cwd()}/src/server/x.ts`);
  const file = `${process.cwd()}/src/server/collab-append.ts`;
  const real = load<typeof import("./collab-append")>("collab-append");
  req.cache[file] = { id: file, filename: file, loaded: true, exports: { ...real, appendBlocks: async (id: string) => void written.push(id) } } as never;

  const w = await makeWorld();
  t.after(() => w.cleanup());
  const { db, owner } = w;
  as(owner);
  const lock = { pageOptions: { locked: true } };
  const page = await w.mk({ ...lock });
  const open = await w.mk({});
  const table = await w.mk({ kind: "database" });
  await w.prop(table.id, "Name", "title");
  const row = await w.mk({ parentId: table.id, ...lock });
  const meeting = await w.mk({ kind: "meeting" });
  await db.insert(meetings).values({ id: meeting.id, workspaceId: w.A.id, ownerUserId: owner.id, createdBy: owner.id, mode: "in_person", language: "en", status: "ready", heldAt: new Date() } as typeof meetings.$inferInsert);
  await db.insert(meetingSummaries).values({ meetingId: meeting.id, versionNo: 1, isCurrent: true, status: "ready", trigger: "manual", model: "zz", promptVersion: "zz", language: "en", inputHash: "zz", overview: "ZZ" } as typeof meetingSummaries.$inferInsert);

  const refused = (r: { ok: boolean; error?: string }, what: string) => {
    assert.equal(r.ok, false, what);
    assert.match(r.error!, /locked/i, what);
  };
  const MA = load<typeof import("./meeting-actions")>("meeting-actions");
  const SA = load<typeof import("./subtable-actions")>("subtable-actions");
  const CA = load<typeof import("./capture-actions")>("capture-actions");
  const LV = load<typeof import("./linked-view-actions")>("linked-view-actions");

  refused(await MA.copySummaryToPage(meeting.id, page.id), "add the summary to a page");
  refused(await SA.ensureRowTable({ rowId: row.id }), "a table in a row");
  refused(await CA.capture({ destId: page.id, text: "ZZ" }), "quick capture");
  refused(await LV.createLinkedView({ hostPageId: page.id, hostBlockId: "zz-b1", databaseId: table.id }), "a linked view");
  refused(await LV.migrateTableComponent({ hostPageId: page.id, hostBlockId: "zz-b2", config: JSON.stringify({ tableId: table.id }) }), "an old table component");
  refused(await LV.createInlineTable({ hostPageId: page.id, hostBlockId: "zz-b3" }), "a new table in a page");
  const form = new FormData();
  form.set("file", new File(["Name\nZZ"], "zz.csv", { type: "text/csv" }));
  form.set("hostPageId", page.id);
  form.set("hostBlockId", "zz-b4");
  refused(await LV.importInlineTable(form), "an imported table in a page");
  assert.deepEqual(written, []);
  assert.equal((await db.select().from(pages).where(eq(pages.parentId, page.id))).length, 0, "no table was made");
  assert.equal((await db.select().from(databaseViews).where(eq(databaseViews.hostPageId, page.id))).length, 0);
  assert.equal((await db.select().from(pages).where(and(eq(pages.parentId, row.id)))).length, 0, "no table was made");

  // An open page still takes them.
  assert.ok((await CA.capture({ destId: open.id, text: "ZZ" })).ok);
  assert.deepEqual(written, [open.id]);
});
