/*
 * Who may rename, retype, re-icon or delete a property (schema = edit the table) and write a cell (edit the row),
 * against Postgres (skipped without DATABASE_URL; pnpm tsx --env-file=.env --test src/server/prop-access.db.test.ts).
 * pageAccess reads outside any transaction, so this commits its rows and deletes the workspace (cascade) at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { databaseProps, pageShares, pages, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
// server-only throws outside Next's server build; stub it for this file.
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

test("against the database: a viewer can't change a property's schema or a cell; an editor can; a row's own edit share opens only its cells", { skip }, async () => {
  const { db } = await import("./db");
  const { propForCell, propForSchema } = await import("./prop-access");
  const tx = db;
  const [ws] = await tx.insert(workspaces).values({ name: "ZZ props" }).returning();
  try {
    {
      const tag = Date.now();
      const person = (name: string) => tx.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role: "member" }).returning().then((r) => r[0]);
      const [owner, viewer, editor, rowEditor] = [await person("owner"), await person("viewer"), await person("editor"), await person("roweditor")];
      const base = { workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0" };
      const [table] = await tx.insert(pages).values({ ...base, title: "ZZ props", kind: "database" }).returning();
      const [row] = await tx.insert(pages).values({ ...base, parentId: table.id, title: "r" }).returning();
      const [prop] = await tx.insert(databaseProps).values({ databasePageId: table.id, name: "Checkbox", type: "checkbox", options: [], config: {}, position: "a1" }).returning();
      await tx.insert(pageShares).values([
        { pageId: table.id, userId: viewer.id, level: "view", createdBy: owner.id },
        { pageId: table.id, userId: editor.id, level: "edit", createdBy: owner.id },
        { pageId: table.id, userId: rowEditor.id, level: "view", createdBy: owner.id },
        { pageId: row.id, userId: rowEditor.id, level: "edit", createdBy: owner.id },
      ]);
      const forbidden = /can't edit/;
      // Rename, retype, icon and delete all go through propForSchema.
      await assert.rejects(propForSchema(viewer, prop.id), forbidden);
      await assert.rejects(propForCell(viewer, row.id, prop.id), forbidden);
      assert.equal((await propForSchema(editor, prop.id)).prop.name, "Checkbox");
      assert.equal((await propForCell(editor, row.id, prop.id)).row.id, row.id);
      assert.equal((await propForSchema(owner, prop.id)).database.id, table.id);
      // Someone who can edit only that row writes its cells but can't touch the schema.
      assert.equal((await propForCell(rowEditor, row.id, prop.id)).prop.id, prop.id);
      await assert.rejects(propForSchema(rowEditor, prop.id), forbidden);
      // A row from another table is refused.
      const [other] = await tx.insert(pages).values({ ...base, title: "ZZ other", kind: "database" }).returning();
      const [stray] = await tx.insert(pages).values({ ...base, parentId: other.id, title: "s" }).returning();
      await assert.rejects(propForCell(owner, stray.id, prop.id), /isn't in this table/);
    }
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
