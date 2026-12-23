/*
 * PRD 7.6 line 513: View reads the page, its files, history and comments; lines 755 and 769: clients have no history.
 * Workspaces "ZZ search A/B" (test-world), removed at the end. Run alone: pnpm exec tsx --env-file=.env --test src/server/history-roles.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { pageVersions, pages, rowChangeLog } from "./db/schema";
import { as, bodyState, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("page and row history by role", { skip, timeout: 240_000 }, async () => {
  const w = await makeWorld();
  const { db, owner, member, member2, admin, guest } = w;
  try {
    const tools = load<typeof import("./page-tools")>("page-tools");
    const history = load<typeof import("./automations/history")>("automations/history");
    const table = await w.mk({ title: "ZZ roles table", kind: "database", accessRestricted: true });
    await w.prop(table.id, "Name", "title");
    const notes = await w.prop(table.id, "Notes", "text");
    const rate = await w.prop(table.id, "Rate", "text", { hiddenFrom: ["member", "guest"] });
    const row = await w.mk({ title: "ZZ roles row", parentId: table.id, rowNumber: 1 });
    for (const [u, level] of [[member, "view"], [member2, "edit"]] as const) {
      await w.share(table.id, u.id, level);
      await w.share(row.id, u.id, level);
    }
    await w.share(table.id, owner.id, "full");
    const [version] = await db.insert(pageVersions).values({ pageId: row.id, state: bodyState(["ZZ old words"]) as never, editorIds: [owner.id] }).returning();
    await db.insert(rowChangeLog).values([
      { workspaceId: w.A.id, pageId: row.id, kind: "workflow", sourceId: randomUUID(), label: "ZZ flow", propIds: [notes.id, rate.id] },
      { workspaceId: w.A.id, pageId: row.id, kind: "workflow", sourceId: randomUUID(), label: "ZZ rate only", propIds: [rate.id] },
    ]);

    // A member who can only view reads both, and can change nothing.
    as(member);
    assert.equal((await tools.listPageVersions(row.id)).length, 1);
    const seen = await tools.previewPageVersion(version.id);
    assert.ok(seen.ok && seen.data.html.includes("ZZ old words"), JSON.stringify(seen));
    const refused = await tools.restorePageVersion(version.id);
    assert.equal(refused.ok, false);
    assert.match(refused.ok ? "" : refused.error, /edit/i);
    const changes = await history.listRowChanges(row.id);
    assert.deepEqual(changes.map((c) => c.columns), [["Notes"]], "a hidden column, and a change to it alone, stay out");
    assert.equal(JSON.stringify(changes).includes("Rate"), false);

    as(member2);
    assert.equal((await tools.listPageVersions(row.id)).length, 1);
    assert.deepEqual((await history.listRowChanges(row.id)).map((c) => c.columns), [["Notes"]]);

    as(admin);
    await w.share(table.id, admin.id, "full");
    await w.share(row.id, admin.id, "full");
    assert.equal((await history.listRowChanges(row.id)).length, 2);

    // A client opens the page shared with them, and has no history of it at all.
    const note = await w.mk({ title: "ZZ client page" });
    await w.share(note.id, guest.id, "view");
    const [noteVersion] = await db.insert(pageVersions).values({ pageId: note.id, state: bodyState(["ZZ internal words"]) as never, editorIds: [owner.id] }).returning();
    as(guest);
    await load<typeof import("./pages")>("pages").requirePage(guest as never, note.id, "view");
    await assert.rejects(() => tools.listPageVersions(note.id), /version/);
    const blocked = await tools.previewPageVersion(noteVersion.id);
    assert.equal(blocked.ok, false);
    assert.equal((await tools.restorePageVersion(noteVersion.id)).ok, false);
    assert.deepEqual(await history.listRowChanges(note.id), []);

    // Somebody without the page gets nothing.
    await db.update(pages).set({ accessRestricted: true }).where(eq(pages.id, row.id));
    const [stranger] = [w.bOwner];
    as(stranger);
    await assert.rejects(() => tools.listPageVersions(row.id));
    await assert.rejects(() => history.listRowChanges(row.id));
  } finally {
    await w.cleanup();
  }
});
