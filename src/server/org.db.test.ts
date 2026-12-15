/*
 * Organisation settings against Postgres (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/org.db.test.ts). Everything runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { teamMembers, teams, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("against the database: two organisations keep separate details, time zones, teams and people", { skip }, async () => {
  const { db } = await import("./db");
  const { getOrgGeneral, getOrgPeople } = await import("./org");
  await db
    .transaction(async (tx) => {
      const email = `zz-org-${Date.now()}@example.com`;
      const [a] = await tx.insert(workspaces).values({ name: "ZZ Org A", settings: { org: { legalName: "A Pvt Ltd", taxId: "AAA" }, "workspace.timezone": "Asia/Kolkata", "tables.currency": "INR" } }).returning();
      const [b] = await tx.insert(workspaces).values({ name: "ZZ Org B", settings: { org: { legalName: "B LLC" }, "workspace.timezone": "America/New_York", "tables.currency": "USD" } }).returning();
      const [ua] = await tx.insert(users).values({ workspaceId: a.id, email, name: "Zed", role: "owner" }).returning();
      const [ub] = await tx.insert(users).values({ workspaceId: b.id, email, name: "Zed", role: "member" }).returning();
      const [other] = await tx.insert(users).values({ workspaceId: a.id, email: `x-${email}`, name: "Ex", removedAt: new Date(), active: false }).returning();
      const [design] = await tx.insert(teams).values({ workspaceId: a.id, name: "Design", color: "blue" }).returning();
      await tx.insert(teamMembers).values({ teamId: design.id, userId: ua.id });

      // The same email sees each organisation's own details, role and teams.
      const [ga, gb] = [await getOrgGeneral(ua, tx), await getOrgGeneral(ub, tx)];
      assert.deepEqual([ga.name, ga.details.legalName, ga.timezone, ga.currency, ga.canManage], ["ZZ Org A", "A Pvt Ltd", "Asia/Kolkata", "INR", true]);
      assert.deepEqual([gb.name, gb.details.legalName, gb.timezone, gb.currency, gb.canManage], ["ZZ Org B", "B LLC", "America/New_York", "USD", false]);
      const [pa, pb] = [await getOrgPeople(ua, tx), await getOrgPeople(ub, tx)];
      assert.deepEqual(pa.teams.map((t) => t.name), ["Design"]);
      assert.deepEqual(pb.teams, []);
      assert.deepEqual(pa.people.find((p) => p.id === ua.id)?.teams.map((t) => t.name), ["Design"]);
      assert.equal(pa.people.some((p) => p.id === other.id), false, "removed people are hidden");

      // Saving one organisation's details (the saveOrgGeneral statement) leaves the other's and its email setup alone.
      await tx.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ email: { mode: "log" } })}::jsonb` }).where(eq(workspaces.id, a.id));
      await tx
        .update(workspaces)
        .set({ name: "ZZ Org A2", settings: sql`(${workspaces.settings} - array['org','workspace.timezone','tables.currency']::text[]) || ${JSON.stringify({ org: { legalName: "A2" } })}::jsonb` })
        .where(eq(workspaces.id, a.id));
      const [a2] = await tx.select().from(workspaces).where(eq(workspaces.id, a.id));
      assert.deepEqual(a2.settings, { org: { legalName: "A2" }, email: { mode: "log" } });
      assert.equal((await getOrgGeneral(ub, tx)).details.legalName, "B LLC");
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
