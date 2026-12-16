/*
 * Settings ▸ Security against Postgres (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/security.db.test.ts). Everything runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { databaseForms, pages, shareLinks, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("against the database: public links and forms stop resolving while their toggle is off, per organisation", { skip }, async () => {
  const { db } = await import("./db");
  const { liveForm, liveLink, orgSecurity } = await import("./org-security");
  await db
    .transaction(async (tx) => {
      const stamp = Date.now();
      const org = async (name: string) => {
        const [ws] = await tx.insert(workspaces).values({ name, settings: { email: { mode: "log" } } }).returning();
        const [u] = await tx.insert(users).values({ workspaceId: ws.id, email: `zz-sec-${stamp}-${name}@example.com`, name, role: "owner" }).returning();
        const base = { workspaceId: ws.id, ownerId: u.id, createdBy: u.id };
        const [page] = await tx.insert(pages).values({ ...base, position: "a0", title: "ZZ shared" }).returning();
        const [table] = await tx.insert(pages).values({ ...base, position: "a1", title: "ZZ table", kind: "database" }).returning();
        const link = `zzlink${stamp}${name}`.padEnd(24, "x");
        const form = `zzform${stamp}${name}`.padEnd(24, "x");
        await tx.insert(shareLinks).values({ token: link, pageId: page.id, level: "view", createdBy: u.id });
        await tx.insert(databaseForms).values({ databasePageId: table.id, token: form, name: "ZZ form", title: "ZZ form", createdBy: u.id });
        return { ws, page, link, form };
      };
      const a = await org("A");
      const b = await org("B");
      // The saveSecurity statement: merge into settings, keeping the other keys.
      const setSec = (id: string, s: Record<string, unknown>) =>
        tx.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ "org.security": s })}::jsonb` }).where(eq(workspaces.id, id));

      assert.ok(await liveLink(null, a.link, tx), "on by default");
      assert.ok(await liveForm(a.form, tx));

      await setSec(a.ws.id, { publicLinks: false, publicForms: false });
      assert.equal(await liveLink(null, a.link, tx), null, "link hidden while off");
      assert.equal(await liveForm(a.form, tx), null, "form hidden while off");
      assert.ok(await liveLink(a.page.id, undefined, tx), "the page's own lookup (share dialog) still sees the link");
      assert.equal((await tx.select().from(shareLinks).where(eq(shareLinks.token, a.link))).length, 1, "not deleted");
      // Organisation B is untouched.
      assert.ok(await liveLink(null, b.link, tx));
      assert.ok(await liveForm(b.form, tx));
      assert.equal((await orgSecurity(b.ws.id, tx)).publicLinks, true);
      const [ws] = await tx.select().from(workspaces).where(eq(workspaces.id, a.ws.id));
      assert.deepEqual(ws.settings.email, { mode: "log" }, "other settings kept");

      await setSec(a.ws.id, { publicLinks: true, publicForms: true });
      assert.ok(await liveLink(null, a.link, tx), "back on restores the link");
      assert.ok(await liveForm(a.form, tx), "back on restores the form");
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
