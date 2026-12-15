/*
 * People rules against Postgres: invite and default teamspaces (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/org-people.db.test.ts). Everything runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { auditLog, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("against the database: invite, default teamspaces and their rules", { skip }, async () => {
  const { db } = await import("./db");
  const { inviteInto, setDefaultIn, OrgRefusal } = await import("./org");
  await db
    .transaction(async (tx) => {
      const tag = `zz-ppl-${Date.now()}`;
      const at = (s: string) => `${s}-${tag}@example.com`;
      const [a] = await tx.insert(workspaces).values({ name: "ZZ People A" }).returning();
      const [b] = await tx.insert(workspaces).values({ name: "ZZ People B" }).returning();
      const [owner] = await tx.insert(users).values({ workspaceId: a.id, email: at("owner"), name: "Owner", role: "owner" }).returning();
      const [member] = await tx.insert(users).values({ workspaceId: a.id, email: at("member"), name: "Mem", role: "member" }).returning();
      const [gone] = await tx.insert(users).values({ workspaceId: a.id, email: at("gone"), name: "Gone", role: "admin", active: false, removedAt: new Date() }).returning();
      const [guest] = await tx.insert(users).values({ workspaceId: a.id, email: at("guest"), name: "Guest", role: "guest" }).returning();
      // Org B: the same "gone" email, active, plus its own teamspace.
      const [bOwner] = await tx.insert(users).values({ workspaceId: b.id, email: at("gone"), name: "Gone in B", role: "owner" }).returning();
      const [bSpace] = await tx.insert(teamspaces).values({ workspaceId: b.id, name: "B space", createdBy: bOwner.id }).returning();

      const [general] = await tx.insert(teamspaces).values({ workspaceId: a.id, name: "General", createdBy: owner.id, isDefault: true }).returning();
      const [design] = await tx.insert(teamspaces).values({ workspaceId: a.id, name: "Design", createdBy: owner.id, visibility: "private" }).returning();
      const [team] = await tx.insert(teams).values({ workspaceId: a.id, name: "Sales" }).returning();
      const spacesOf = async (userId: string) => (await tx.select({ id: teamspaceMembers.teamspaceId }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, userId))).map((r) => r.id).sort();

      // Owner invites: a removed row comes back, a new row is made, an active one is "already a member", junk is invalid.
      const res = await inviteInto(owner, { emails: [at("gone"), at("new"), at("member").toUpperCase(), "nope", at("new")], role: "member", teamIds: [team.id], teamspaceIds: [design.id] }, tx);
      assert.deepEqual(
        res.map((r) => r.status),
        ["invited", "invited", "member", "invalid"],
      );
      const [back] = await tx.select().from(users).where(eq(users.id, gone.id));
      assert.deepEqual([back.active, back.removedAt, back.role], [true, null, "member"], "the removed row is restored, not duplicated");
      const [fresh] = await tx.select().from(users).where(and(eq(users.workspaceId, a.id), eq(users.email, at("new"))));
      assert.deepEqual(await spacesOf(fresh.id), [general.id, design.id].sort(), "chosen and default teamspaces");
      assert.deepEqual(await spacesOf(gone.id), [general.id, design.id].sort());
      assert.equal((await tx.select().from(teamMembers).where(eq(teamMembers.teamId, team.id))).length, 2);
      assert.equal((await tx.select().from(auditLog).where(and(eq(auditLog.workspaceId, a.id), eq(auditLog.action, "org.invite")))).length, 2, "one audit row per invite");

      // Two-org isolation: org B's row with the same email and its teamspace are untouched; B's teamspace can't be picked.
      const [bRow] = await tx.select().from(users).where(eq(users.id, bOwner.id));
      assert.deepEqual([bRow.role, bRow.active, bRow.name], ["owner", true, "Gone in B"]);
      assert.deepEqual(await spacesOf(bOwner.id), []);
      assert.equal((await tx.select().from(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, bSpace.id))).length, 0);
      await assert.rejects(inviteInto(owner, { emails: [at("x")], role: "member", teamIds: [], teamspaceIds: [bSpace.id] }, tx), OrgRefusal);

      // Security: members can't invite by default; with "members" they can, but not admins nor private teamspaces they can't see.
      await assert.rejects(inviteInto(member, { emails: [at("m1")], role: "member", teamIds: [], teamspaceIds: [] }, tx), OrgRefusal);
      await assert.rejects(inviteInto(guest, { emails: [at("g1")], role: "member", teamIds: [], teamspaceIds: [] }, tx), OrgRefusal);
      await tx.update(workspaces).set({ settings: { "org.security": { invite: "members" } } }).where(eq(workspaces.id, a.id));
      assert.equal((await inviteInto(member, { emails: [at("m1")], role: "member", teamIds: [], teamspaceIds: [] }, tx))[0].status, "invited");
      await assert.rejects(inviteInto(member, { emails: [at("m2")], role: "admin", teamIds: [], teamspaceIds: [] }, tx), OrgRefusal);
      await assert.rejects(inviteInto(member, { emails: [at("m2")], role: "member", teamIds: [], teamspaceIds: [design.id] }, tx), OrgRefusal);
      await assert.rejects(inviteInto(guest, { emails: [at("g1")], role: "member", teamIds: [], teamspaceIds: [] }, tx), OrgRefusal);

      // Guests: refused when Allow guests is off; when on, a guest doesn't join default teamspaces.
      await tx.update(workspaces).set({ settings: { "org.security": { allowGuests: false } } }).where(eq(workspaces.id, a.id));
      await assert.rejects(inviteInto(owner, { emails: [at("g2")], role: "guest", teamIds: [], teamspaceIds: [] }, tx), /Guests are turned off/);
      await tx.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, a.id));
      await inviteInto(owner, { emails: [at("g2")], role: "guest", teamIds: [], teamspaceIds: [design.id] }, tx);
      const [g2] = await tx.select().from(users).where(and(eq(users.workspaceId, a.id), eq(users.email, at("g2"))));
      assert.deepEqual(await spacesOf(g2.id), [design.id]);

      // Default on: becomes Open, every active non-guest joins; nobody else's org is touched. Members can't do it.
      await assert.rejects(setDefaultIn(member, design.id, true, tx), OrgRefusal);
      await assert.rejects(setDefaultIn(owner, bSpace.id, true, tx), OrgRefusal);
      await setDefaultIn(owner, design.id, true, tx);
      const [d] = await tx.select().from(teamspaces).where(eq(teamspaces.id, design.id));
      assert.deepEqual([d.isDefault, d.visibility], [true, "open"]);
      const inDesign = (await tx.select({ id: teamspaceMembers.userId }).from(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, design.id))).map((r) => r.id);
      for (const u of [owner.id, member.id, gone.id, fresh.id]) assert.ok(inDesign.includes(u), "every active member joins");
      assert.ok(!inDesign.includes(guest.id), "guests don't");
      assert.ok(inDesign.includes(g2.id), "an invited guest already in it stays");
      // Off removes nobody.
      await setDefaultIn(owner, design.id, false, tx);
      assert.equal((await tx.select().from(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, design.id))).length, inDesign.length);
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
