/*
 * PBS-7.2.20 re-importing into a table against Postgres (skipped without DATABASE_URL;
 * pnpm exec tsx --env-file=.env --test src/server/import-duplicates.db.test.ts): a file whose rows already exist is
 * detected (case and whitespace ignored) and merged, skipped or kept as a whole. Uses its own workspace, deleted at the end.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { auditLog, databaseProps, pages, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

test("against the database: re-import detects duplicates, then merge / skip / keep both", { skip }, async () => {
  const { db } = await import("./db");
  const { checkImportDuplicates, importIntoTable } = await import("./import-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ import duplicates" }).returning();
  try {
    const [me] = await db.insert(users).values({ workspaceId: ws.id, email: `zz-import-${Date.now()}@example.com`, name: "ZZ", role: "member" }).returning();
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, position: "a0", title: "ZZ Clients", kind: "database" }).returning();
    const [city, phone] = [crypto.randomUUID(), crypto.randomUUID()];
    await db.insert(databaseProps).values([
      { id: crypto.randomUUID(), databasePageId: table.id, name: "Name", type: "title", options: [], config: {}, position: "a0" },
      { id: city, databasePageId: table.id, name: "City", type: "text", options: [], config: {}, position: "a1" },
      { id: phone, databasePageId: table.id, name: "Phone", type: "text", options: [], config: {}, position: "a2" },
    ]);
    await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, parentId: table.id, position: "a0", title: "Acme Ltd", props: { [city]: "Pune" }, rowNumber: 1 });

    // Headers differ slightly from the fields ("Names", "Citys"); the mapping is what the wizard sends.
    const sheets = [{ name: "S", headers: ["Names", "Citys", "Phone"], rows: [{ Names: "  ACME   ltd ", Citys: "Mumbai", Phone: "123" }, { Names: "Beta", Citys: "Delhi", Phone: "" }] }];
    const names = (await db.select({ id: databaseProps.id, name: databaseProps.name }).from(databaseProps).where(eq(databaseProps.databasePageId, table.id))).reduce((m, p) => ({ ...m, [p.name]: p.id }), {} as Record<string, string>);
    const cfg = (defaultResolution: "merge" | "skip" | "keep", mergeMode: "fill" | "overwrite" = "fill") => ({
      mappings: [{ header: "Names", targetPropId: names.Name }, { header: "Citys", targetPropId: names.City }, { header: "Phone", targetPropId: names.Phone }],
      defaultResolution,
      mergeMode,
    });
    const rows = async () => (await db.select().from(pages).where(eq(pages.parentId, table.id))).sort((a, b) => a.title.localeCompare(b.title));

    const check = await checkImportDuplicates(me, table, sheets, cfg("skip"));
    assert.equal(check.matches.length, 1);

    const skipped = await importIntoTable(me, table, sheets, cfg("skip"));
    assert.deepEqual([skipped.inserted, skipped.merged, skipped.skipped], [1, 0, 1]);
    assert.equal((await rows()).length, 2); // Acme untouched, Beta added

    const merged = await importIntoTable(me, table, sheets, cfg("merge")); // Beta is now a duplicate too
    assert.equal(merged.merged, 1); // Beta is identical: nothing to change
    assert.equal((await rows()).length, 2);
    const acme = (await rows()).find((r) => /^acme/i.test(r.title))!;
    assert.equal((acme.props as Record<string, unknown>)[city], "Pune"); // fill keeps what was there
    assert.equal((acme.props as Record<string, unknown>)[phone], "123");

    await importIntoTable(me, table, sheets, cfg("merge", "overwrite"));
    assert.equal(((await rows()).find((r) => /^acme/i.test(r.title))!.props as Record<string, unknown>)[city], "Mumbai");
    assert.equal((await rows()).find((r) => /^acme/i.test(r.title))!.title, "Acme Ltd"); // overwrite never rewrites the matched title

    const kept = await importIntoTable(me, table, sheets, cfg("keep"));
    assert.equal(kept.inserted, 2);
    assert.equal((await rows()).length, 4);
  } finally {
    await purgeAuditLog(db, [ws.id]);
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
