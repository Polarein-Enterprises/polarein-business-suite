/*
 * R34-10: a form on a full table (PRD TB-1: 50,000 rows) says it takes no more answers, and tells the form's owner once.
 * Skipped without DATABASE_URL. Run alone. A throw-away workspace "ZZ full form", deleted at the end. No mail is sent.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

test("a form on a full table", { skip, timeout: 300_000 }, async () => {
  process.env.TRUST_PROXY = "true";
  const { db, schema } = await import("./db");
  const { submitForm } = await import("./form-submit");
  const { FORM_CLOSED } = await import("@/lib/forms");
  const { sentence } = await import("@/lib/notify/sentences");
  const { workspaces, users, pages, databaseProps, databaseForms, notifications } = schema;
  const stamp = Date.now();
  const [ws] = await db.insert(workspaces).values({ name: `ZZ full form ${stamp}` }).returning();
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `zz-full-${stamp}@example.com`, name: "ZZ owner", role: "member" }).returning();
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0", title: "ZZ full", kind: "database" }).returning();
    const [title] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Name", type: "title", position: "a0" }).returning();
    await db.execute(sql`insert into pages (workspace_id, parent_id, owner_id, created_by, position, title, row_number)
      select ${ws.id}, ${table.id}, ${owner.id}, ${owner.id}, 'a' || lpad(g::text, 6, '0'), 'ZZ', g from generate_series(1, 49999) g`);
    const token = `zzfull${stamp}`.padEnd(24, "x");
    await db.insert(databaseForms).values({ databasePageId: table.id, token, name: "ZZ enquiry", title: "ZZ enquiry", status: "open", access: "public", createdBy: owner.id, fields: [{ propId: title.id, required: true }] });
    let ip = 0;
    const post = () => {
      const fd = new FormData();
      fd.set("_hp", "");
      fd.set("_t", String(Date.now() - 10_000));
      fd.set("payload", JSON.stringify({ [title.id]: "ZZ answer" }));
      return submitForm(new Request("http://localhost/api/forms/x/submit", { method: "POST", body: fd, headers: { "x-forwarded-for": `203.0.113.${++ip}` } }), token, null);
    };
    assert.equal((await post()).status, 201, "the 50,000th row still fits");
    for (let i = 0; i < 2; i++) {
      const full = await post();
      assert.equal(full.status, 403);
      assert.equal(((await full.json()) as { error: string }).error, FORM_CLOSED);
    }
    const told = (await db.select().from(notifications).where(and(eq(notifications.userId, owner.id), eq(notifications.pageId, table.id)))).filter((n) => (n.params as { outcome?: string }).outcome === "full");
    assert.equal(told.length, 1, "the owner hears it once");
    assert.equal(sentence("form.submitted", { title: "ZZ enquiry", outcome: "full" }), "ZZ enquiry can't take answers: its table is full");
  } finally {
    await db.execute(sql`update pages set parent_id = null where workspace_id = ${ws.id} and parent_id is not null`);
    await purgeAuditLog(db, [ws.id]);
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
