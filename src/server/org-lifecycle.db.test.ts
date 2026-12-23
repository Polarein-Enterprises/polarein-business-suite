/*
 * Leave, transfer and delete organisation against Postgres (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/org-lifecycle.db.test.ts). Everything runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("against the database: leave, transfer and delete keep owners and organisations apart", { skip }, async () => {
  const { db } = await import("./db");
  const { leaveOrg, membershipRows, setOrgDeleted, transferOwnership } = await import("./org-lifecycle");
  await db
    .transaction(async (tx) => {
      const tag = `zz-life-${Date.now()}`;
      const [a] = await tx.insert(workspaces).values({ name: "ZZ Life A" }).returning();
      const [b] = await tx.insert(workspaces).values({ name: "ZZ Life B" }).returning();
      const [owner] = await tx.insert(users).values({ workspaceId: a.id, email: `o-${tag}@example.com`, name: "Owner", role: "owner" }).returning();
      const [mem] = await tx.insert(users).values({ workspaceId: a.id, email: `m-${tag}@example.com`, name: "Mem", role: "member" }).returning();
      const [guest] = await tx.insert(users).values({ workspaceId: a.id, email: `g-${tag}@example.com`, name: "Guest", role: "guest" }).returning();
      // The same two people in B, where the member is B's owner.
      const [ownerB] = await tx.insert(users).values({ workspaceId: b.id, email: owner.email, name: "Owner", role: "member" }).returning();
      const [memB] = await tx.insert(users).values({ workspaceId: b.id, email: mem.email, name: "Mem", role: "owner" }).returning();

      // The last owner can't leave; transfer to a guest is refused.
      assert.match((await leaveOrg(owner, tx))!, /someone else an owner/);
      assert.ok(await transferOwnership(owner, guest.id, false, tx));
      assert.ok(await transferOwnership(mem, owner.id, false, tx), "a member can't transfer");

      // Make owner (kept): both owners. Transfer (not kept): the old owner becomes admin.
      assert.equal(await transferOwnership(owner, mem.id, true, tx), null);
      const roles = async () => Object.fromEntries((await tx.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, [owner.id, mem.id, ownerB.id, memB.id]))).map((r) => [r.id, r.role]));
      assert.deepEqual(await roles(), { [owner.id]: "owner", [mem.id]: "owner", [ownerB.id]: "member", [memB.id]: "owner" });
      await tx.update(users).set({ role: "member" }).where(eq(users.id, mem.id));
      assert.equal(await transferOwnership(owner, mem.id, false, tx), null);
      assert.deepEqual(await roles(), { [owner.id]: "admin", [mem.id]: "owner", [ownerB.id]: "member", [memB.id]: "owner" }, "B is untouched");

      // Leave: the same as removed; out of teams and teamspaces, except one they solely own. B is untouched.
      const [t] = await tx.insert(teams).values({ workspaceId: a.id, name: "Design", color: "blue" }).returning();
      await tx.insert(teamMembers).values({ teamId: t.id, userId: owner.id });
      const [ts1] = await tx.insert(teamspaces).values({ workspaceId: a.id, name: `Shared ${tag}`, createdBy: mem.id }).returning();
      const [ts2] = await tx.insert(teamspaces).values({ workspaceId: a.id, name: `Mine ${tag}`, createdBy: owner.id }).returning();
      await tx.insert(teamspaceMembers).values([
        { teamspaceId: ts1.id, userId: owner.id, role: "member", sidebarPosition: "a0" },
        { teamspaceId: ts1.id, userId: mem.id, role: "owner", sidebarPosition: "a0" },
        { teamspaceId: ts2.id, userId: owner.id, role: "owner", sidebarPosition: "a1" },
      ]);
      assert.equal(await leaveOrg(owner, tx), null);
      const [left] = await tx.select().from(users).where(eq(users.id, owner.id));
      assert.deepEqual([left.active, left.removedAt instanceof Date], [false, true]);
      assert.deepEqual(await tx.select().from(teamMembers).where(eq(teamMembers.userId, owner.id)), []);
      assert.deepEqual((await tx.select({ ts: teamspaceMembers.teamspaceId }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, owner.id))).map((r) => r.ts), [ts2.id]);
      assert.deepEqual((await membershipRows(owner.email, tx)).map((r) => r.workspaceId), [b.id]);

      // Delete A: hidden from its member at once, still listed (last) for its owner; cancel restores it.
      await tx.update(users).set({ active: true }).where(eq(users.id, owner.id));
      await setOrgDeleted(mem, true, tx);
      assert.deepEqual((await membershipRows(owner.email, tx)).map((r) => r.workspaceId), [b.id], "A's admin no longer sees it");
      assert.deepEqual((await membershipRows(mem.email, tx)).map((r) => r.workspaceId), [b.id, a.id], "A's owner sees it, after the live one");
      const [bRow] = await tx.select().from(workspaces).where(eq(workspaces.id, b.id));
      assert.equal(bRow.deletedAt, null);
      await setOrgDeleted(mem, false, tx);
      assert.deepEqual((await membershipRows(owner.email, tx)).map((r) => r.workspaceId).sort(), [a.id, b.id].sort());
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
