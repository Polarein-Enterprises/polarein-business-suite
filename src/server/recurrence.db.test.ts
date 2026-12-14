/*
 * PBS-7.2.18 recurring copies against Postgres (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/recurrence.db.test.ts). Everything runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import type { Prop } from "../lib/props/types";
import { databaseProps, pages, rowLinks, rowTemplates, users } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");
const prop = (name: string, type: Prop["type"], config: Prop["config"] = {}): Prop => ({ id: crypto.randomUUID(), name, type, options: [], config, description: null });

test("against the database: a copy from a row template takes its me/today defaults, the occurrence's due date and the row's sub-items", { skip }, async () => {
  const { db } = await import("./db");
  const { makeCopy } = await import("../../server/recurrence");
  await db
    .transaction(async (tx) => {
      const [me] = await tx.select({ id: users.id, ws: users.workspaceId }).from(users).limit(1);
      const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
      const [table] = await tx.insert(pages).values({ ...base, title: "ZZ gap recurring template", kind: "database" }).returning();
      const title = prop("Name", "title");
      const owner = prop("Owner", "person");
      const due = prop("Due", "date");
      const notes = prop("Notes", "text");
      const parent = prop("Parent item", "relation", { relation: { databaseId: table.id, pairedPropId: null, limit: 1, parentItem: true } as never });
      const props = [title, owner, due, notes, parent];
      await tx.insert(databaseProps).values(props.map((p, i) => ({ id: p.id, databasePageId: table.id, name: p.name, type: p.type, options: [], config: p.config, position: `a${i}` })));

      const [row] = await tx.insert(pages).values({ ...base, parentId: table.id, title: "Weekly report", props: { [due.id]: "2026-12-15", [notes.id]: "row notes" } }).returning();
      const [kid] = await tx.insert(pages).values({ ...base, parentId: table.id, position: "a1", title: "Collect numbers", props: { [due.id]: "2026-12-16" } }).returning();
      await tx.insert(rowLinks).values({ propId: parent.id, fromRowId: kid.id, toRowId: row.id, position: "a0", createdBy: me.id });
      const [tpl] = await tx
        .insert(rowTemplates)
        .values({ databasePageId: table.id, name: "Report", position: "a0", createdBy: me.id, defaults: { [owner.id]: { token: "me" }, [due.id]: { token: "today" }, [notes.id]: "from template" } })
        .returning();

      const id = await makeCopy(tx, { row, table, ownerId: me.id, due: "2026-12-22", datePropId: due.id, templateId: tpl.id, tz: "Asia/Kolkata", now: new Date("2026-12-15T06:00:00Z") });
      const [copy] = await tx.select().from(pages).where(eq(pages.id, id));
      assert.equal(copy.title, "Weekly report");
      assert.deepEqual(copy.props, { [owner.id]: [me.id], [due.id]: "2026-12-22", [notes.id]: "from template" });
      assert.equal(copy.createdBy, me.id);
      assert.ok(copy.rowNumber && copy.rowNumber > 0);

      // The sub-item is copied under the new row, a week later like its parent (offset from the row's due, not "today").
      const kids = await tx.select({ title: pages.title, props: pages.props }).from(rowLinks).innerJoin(pages, eq(pages.id, rowLinks.fromRowId)).where(and(eq(rowLinks.propId, parent.id), eq(rowLinks.toRowId, id)));
      assert.deepEqual(kids, [{ title: "Collect numbers", props: { [due.id]: "2026-12-23" } }]);

      // Without a template the row's own cells are copied.
      const plain = await makeCopy(tx, { row, table, ownerId: me.id, due: "2026-12-29", datePropId: due.id, templateId: null, tz: "Asia/Kolkata", now: new Date() });
      const [p2] = await tx.select({ props: pages.props }).from(pages).where(eq(pages.id, plain));
      assert.deepEqual(p2.props, { [due.id]: "2026-12-29", [notes.id]: "row notes" });
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
