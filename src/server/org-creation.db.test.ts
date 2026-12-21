/*
 * Who can create organisations, against Postgres (skipped without DATABASE_URL; run with
 * pnpm exec tsx --env-file=.env --test src/server/org-creation.db.test.ts). Rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { auditLog, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("against the database: organisation creation follows Security, strictest wins, guests never, changes are audited", { skip }, async () => {
  const { db } = await import("./db");
  const { applySecurityPatch, organisationCreation } = await import("./org-security");
  await db
    .transaction(async (tx) => {
      const stamp = Date.now();
      const org = async (name: string, security?: Record<string, unknown>) => {
        const [ws] = await tx.insert(workspaces).values({ name, settings: security ? { "org.security": security } : {} }).returning();
        return ws;
      };
      const join = async (workspaceId: string, email: string, role: "owner" | "admin" | "member" | "guest") => {
        const [u] = await tx.insert(users).values({ workspaceId, email, name: email, role }).returning();
        return u;
      };
      const mail = (n: string) => `zz-org-${stamp}-${n}@example.com`;
      const a = await org("ZZ A"); // no value saved: the default, "admins"

      await join(a.id, mail("guest"), "guest");
      await join(a.id, mail("member"), "member");
      await join(a.id, mail("admin"), "admin");
      const owner = await join(a.id, mail("owner"), "owner");
      const may = async (n: string) => (await organisationCreation(mail(n), tx)).ok;
      assert.equal(await may("guest"), false, "a guest is refused");
      assert.equal(await may("member"), false, "a member is refused under the default");
      assert.equal(await may("admin"), true, "an admin is allowed under the default");
      assert.equal(await may("owner"), true, "an owner is allowed");
      assert.equal(await may("nobody"), false, "someone with no membership is refused");
      const refused = await organisationCreation(mail("member"), tx);
      assert.ok(!refused.ok && refused.error === "Your organisation only lets owners and admins create new organisations. Ask an owner.");

      // Two organisations: the stricter one decides, even though the other is open.
      const open = await org("ZZ Open", { createOrganisations: "members" });
      const closed = await org("ZZ Closed", { createOrganisations: "owners" });
      await join(open.id, mail("two"), "member");
      assert.equal(await may("two"), true, "open organisation alone allows a member");
      await join(closed.id, mail("two"), "admin");
      const two = await organisationCreation(mail("two"), tx);
      assert.ok(!two.ok && /only lets owners create/.test(two.error), "strictest wins");
      // A guest seat elsewhere doesn't count against, nor for, a person.
      await join(closed.id, mail("g2"), "guest");
      await join(open.id, mail("g2"), "member");
      assert.equal(await may("g2"), true, "a guest membership is ignored when they are a member elsewhere");

      // Changing the setting is saved and audited.
      await applySecurityPatch(owner, { createOrganisations: "members" }, tx);
      assert.equal(await may("member"), true, "now members may");
      const rows = await tx.select().from(auditLog).where(and(eq(auditLog.workspaceId, a.id), eq(auditLog.action, "org.security")));
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0].detail, { createOrganisations: "members" });
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
