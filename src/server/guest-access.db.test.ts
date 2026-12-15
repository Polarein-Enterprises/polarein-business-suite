/*
 * Organisation roles on teamspaces against Postgres (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/guest-access.db.test.ts). Everything runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("against the database: guests, teamspace owners, who creates teamspaces, teams, two organisations", { skip }, async () => {
  const { db } = await import("./db");
  const { createTeamspaceError, listedTeamspaceIds, manageTeamspaceError, teamJoiners } = await import("./teamspace-access");
  await db
    .transaction(async (tx) => {
      const tag = `zz-ga-${Date.now()}`;
      const [a] = await tx.insert(workspaces).values({ name: "ZZ A", settings: { "org.security": { createTeamspaces: "admins" } } }).returning();
      const [b] = await tx.insert(workspaces).values({ name: "ZZ B" }).returning();
      const person = (workspaceId: string, name: string, role: "owner" | "admin" | "member" | "guest", extra = {}) =>
        tx.insert(users).values({ workspaceId, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
      const [owner, admin, member, guest, gone] = [await person(a.id, "o", "owner"), await person(a.id, "a", "admin"), await person(a.id, "m", "member"), await person(a.id, "g", "guest"), await person(a.id, "x", "member", { active: false })];
      const bAdmin = await person(b.id, "ba", "admin");
      const ts = (workspaceId: string, name: string, visibility: "open" | "closed" | "private") =>
        tx.insert(teamspaces).values({ workspaceId, name: `${name} ${tag}`, visibility, createdBy: workspaceId === a.id ? owner.id : bAdmin.id }).returning().then((r) => r[0]);
      const [open, closed, theirs] = [await ts(a.id, "Open", "open"), await ts(a.id, "Closed", "closed"), await ts(b.id, "B open", "open")];
      await tx.insert(teamspaceMembers).values([
        { teamspaceId: open.id, userId: owner.id, role: "owner", sidebarPosition: "a0" },
        { teamspaceId: open.id, userId: member.id, role: "member", sidebarPosition: "a0" },
        { teamspaceId: closed.id, userId: guest.id, role: "member", sidebarPosition: "a0" },
      ]);

      // Guests see only the teamspaces they're in; members also see open ones; never another organisation's.
      assert.deepEqual(await listedTeamspaceIds(guest, tx), [closed.id]);
      const mine = await listedTeamspaceIds(member, tx);
      assert.ok(mine.includes(open.id) && !mine.includes(closed.id) && !mine.includes(theirs.id));

      // Settings and people: teamspace owners and organisation owners/admins, not members, not another org's admin.
      assert.equal(await manageTeamspaceError(owner, open.id, tx), null);
      assert.equal(await manageTeamspaceError(admin, open.id, tx), null);
      assert.match((await manageTeamspaceError(member, open.id, tx))!, /Only teamspace owners/);
      assert.match((await manageTeamspaceError(guest, closed.id, tx))!, /Only teamspace owners/);
      assert.match((await manageTeamspaceError(bAdmin, open.id, tx))!, /doesn't exist/);

      // Security ▸ Who can create teamspaces = admins: members refused; guests never; defaults let members in.
      assert.match((await createTeamspaceError(member, tx))!, /Only organisation owners and admins/);
      assert.equal(await createTeamspaceError(admin, tx), null);
      assert.match((await createTeamspaceError(guest, tx))!, /Guests/);
      assert.equal(await createTeamspaceError({ ...bAdmin, role: "member" }, tx), null);

      // Adding a team: its active non-guest people not already in; another organisation's team is unknown.
      const [design] = await tx.insert(teams).values({ workspaceId: a.id, name: `Design ${tag}` }).returning();
      await tx.insert(teamMembers).values([owner, admin, member, guest, gone].map((u) => ({ teamId: design.id, userId: u.id })));
      assert.deepEqual(await teamJoiners(owner, open.id, design.id, tx), [admin.id]);
      assert.equal(await teamJoiners(bAdmin, theirs.id, design.id, tx), null);
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
