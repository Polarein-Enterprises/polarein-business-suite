/*
 * 7.8 GP-9: the teamspace admin service. Skipped without DATABASE_URL; run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/general/teamspace-admin.db.test.ts
 * Own workspaces "ZZ ts-admin A/B", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray } from "drizzle-orm";
import { auditLog, orgRoles, pages, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";
import { purgeAuditLog } from "../test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
type User = typeof users.$inferSelect;
let me: User;

test("teamspace admin: who may, Add me and Make me owner audited, bulk add and archive, no content", { skip, timeout: 180_000 }, async () => {
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me, getBaseUser: async () => me });
  const { db } = load<typeof import("../db")>("db/index");
  const T = load<typeof import("./teamspace-admin-actions")>("general/teamspace-admin-actions");

  const tag = Date.now();
  const [A] = await db.insert(workspaces).values({ name: "ZZ ts-admin A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ ts-admin B" }).returning();
  try {
    const person = (ws: string, name: string, role: User["role"] = "member", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name: `ZZ ${name}`, role, ...extra }).returning().then((r) => r[0]);
    const owner = await person(A.id, "owner", "owner");
    const admin = await person(A.id, "admin", "admin");
    const mem = await person(A.id, "mem");
    const mem2 = await person(A.id, "mem2");
    const off = await person(A.id, "off", "member", { active: false });
    const guest = await person(A.id, "guest", "guest");
    const [role] = await db.insert(orgRoles).values({ workspaceId: A.id, name: "ZZ spaces", capabilities: ["manage_teamspace_settings"] }).returning();
    const custom = await person(A.id, "custom", "member", { customRoleId: role.id });
    const otherAdmin = await person(B.id, "other", "admin");

    const space = async (ws: string, name: string, visibility: "open" | "closed" | "private", by: string) =>
      (await db.insert(teamspaces).values({ workspaceId: ws, name: `ZZ ${name}`, visibility, createdBy: by }).returning())[0];
    const open = await space(A.id, "open", "open", owner.id);
    const priv = await space(A.id, "private", "private", mem.id);
    const orphan = await space(A.id, "orphan", "private", mem.id);
    const foreign = await space(B.id, "foreign", "open", otherAdmin.id);
    const join = (teamspaceId: string, userId: string, r: "owner" | "member" = "member") => db.insert(teamspaceMembers).values({ teamspaceId, userId, role: r, sidebarPosition: "a0" });
    await join(open.id, owner.id, "owner");
    await join(priv.id, mem.id, "owner");
    await join(orphan.id, off.id, "owner"); // an owner who was deactivated: nobody is left
    await db.insert(pages).values([
      { workspaceId: A.id, teamspaceId: priv.id, createdBy: mem.id, position: "a0", title: "ZZ SECRET TITLE" },
      { workspaceId: A.id, teamspaceId: open.id, createdBy: owner.id, position: "a0", title: "ZZ open page" },
      { workspaceId: A.id, teamspaceId: open.id, createdBy: owner.id, position: "a1", title: "ZZ trashed", deletedAt: new Date() },
    ]);
    const roleIn = async (t: { id: string }, u: User) => (await db.select().from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, t.id), eq(teamspaceMembers.userId, u.id))))[0]?.role ?? null;
    const lines = async (action: string) => db.select().from(auditLog).where(and(eq(auditLog.workspaceId, A.id), eq(auditLog.action, action)));
    const ok = <D,>(r: { ok: true; data: D } | { ok: false; error: string }): D => {
      if (!r.ok) assert.fail(r.error);
      return r.data;
    };
    const err = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error);

    // Members, a custom role with "manage teamspace settings" and guests get FORBIDDEN from every action.
    for (const who of [mem, custom, guest]) {
      me = who;
      const tries = [T.listAllTeamspaces(), T.getTeamspaceAdminDetail(open.id), T.addMeToTeamspace(priv.id), T.addPeopleToTeamspaces([who.id], [priv.id]), T.archiveTeamspaces([open.id])];
      for (const r of await Promise.all(tries)) assert.equal(err(r), "Only organisation owners and admins can change this.", `${who.name}`);
    }
    assert.equal(await roleIn(priv, custom), null);

    // Another organisation's admin sees and changes nothing here.
    me = otherAdmin;
    assert.deepEqual(ok(await T.listAllTeamspaces()).teamspaces.map((t) => t.id), [foreign.id]);
    for (const r of [await T.getTeamspaceAdminDetail(open.id), await T.addMeToTeamspace(priv.id), await T.archiveTeamspaces([open.id])]) assert.equal(err(r), "That teamspace doesn't exist.");
    const across = ok(await T.addPeopleToTeamspaces([otherAdmin.id], [open.id]));
    assert.deepEqual(across.rows.map((r) => [r.status, r.teamspace, r.note]), [["refused", null, "That teamspace doesn't exist."]]);
    assert.equal(ok(await T.addPeopleToTeamspaces([mem.id], [foreign.id])).rows[0].note, "That person isn't in this workspace.");
    assert.equal(await roleIn(open, otherAdmin), null);

    // The list: counts and names, never titles; a private teamspace the admin isn't in has no page count.
    me = admin;
    const list = ok(await T.listAllTeamspaces());
    assert.equal(list.ownerless, 1);
    assert.deepEqual(list.teamspaces.map((t) => [t.name, t.members, t.pages, t.owners, t.noOwner, t.isMember]), [
      ["ZZ open", 1, 1, ["ZZ owner"], false, false],
      ["ZZ orphan", 1, null, [], true, false],
      ["ZZ private", 1, null, ["ZZ mem"], false, false],
    ]);
    assert.equal(JSON.stringify(list).includes("SECRET"), false);
    assert.deepEqual(ok(await T.listAllTeamspaces({ visibility: "private", q: "PRIV" })).teamspaces.map((t) => t.id), [priv.id]);
    assert.deepEqual(ok(await T.listAllTeamspaces({ state: "archived" })).teamspaces, []);
    assert.equal(err(await T.getTeamspaceAdminDetail(priv.id)), "Add yourself to see this teamspace.");
    assert.equal(ok(await T.getTeamspaceAdminDetail(open.id)).pages, 1);

    // Add me: one audit line naming the person and the teamspace; details open afterwards.
    assert.equal(err(await T.addMeToTeamspace(priv.id, "owner")), "This teamspace already has an owner. You can join it as a member.");
    assert.equal((await lines("teamspace.admin_joined")).length, 0);
    ok(await T.addMeToTeamspace(priv.id));
    assert.equal(await roleIn(priv, admin), "member");
    const [line] = await lines("teamspace.admin_joined");
    assert.deepEqual([line.actorId, line.actorLabel, line.targetId, line.targetLabel, line.detail], [admin.id, "ZZ admin", priv.id, "ZZ private", { userId: admin.id, person: "ZZ admin", role: "member", from: null }]);
    const detail = ok(await T.getTeamspaceAdminDetail(priv.id));
    assert.deepEqual([detail.pages, detail.members.length], [1, 2]);
    assert.equal(JSON.stringify(detail).includes("SECRET"), false);
    assert.equal(err(await T.addMeToTeamspace(priv.id)), "You're already in this teamspace.");
    assert.equal((await lines("teamspace.admin_joined")).length, 1);

    // Make me owner: only where no active owner is left, also for someone already in.
    ok(await T.addMeToTeamspace(orphan.id, "owner"));
    assert.equal(await roleIn(orphan, admin), "owner");
    assert.equal(ok(await T.listAllTeamspaces()).ownerless, 0);
    assert.equal((await lines("teamspace.admin_joined")).length, 2);
    me = owner;
    assert.equal(err(await T.addMeToTeamspace(orphan.id, "owner")), "This teamspace already has an owner. You can join it as a member.");

    // Bulk add: only what is missing, every row reported, adding yourself audited as Add me.
    const bulk = ok(await T.addPeopleToTeamspaces([mem.id, mem2.id, owner.id, off.id], [open.id, priv.id]));
    const by = (t: { id: string }, u: User) => bulk.rows.find((r) => r.teamspaceId === t.id && r.userId === u.id)!;
    assert.equal(bulk.rows.length, 8);
    assert.deepEqual([by(open, owner).status, by(open, mem).status, by(open, mem2).status, by(open, off).status], ["already", "added", "added", "refused"]);
    assert.deepEqual([by(priv, owner).status, by(priv, mem).status, by(priv, mem2).status], ["added", "already", "added"]);
    assert.deepEqual([bulk.added, bulk.already, bulk.refused], [4, 2, 2]);
    assert.equal(await roleIn(open, off), null);
    const joined = await lines("teamspace.admin_joined");
    assert.equal(joined.length, 3);
    assert.ok(joined.some((l) => l.actorId === owner.id && l.targetId === priv.id));
    assert.ok((await lines("org.teamspace")).some((l) => (l.detail as { teamspaceId: string }).teamspaceId === priv.id));

    // Guests as today's rules: allowed while sharing with guests is, refused when it isn't; never owners.
    assert.equal(ok(await T.addPeopleToTeamspaces([guest.id], [open.id], "owner")).rows[0].note, "Guests can't be teamspace owners.");
    await db.update(workspaces).set({ settings: { "org.security": { allowGuests: false } } }).where(eq(workspaces.id, A.id));
    const refused = ok(await T.addPeopleToTeamspaces([guest.id], [open.id])).rows[0];
    assert.equal(refused.status, "refused");
    assert.match(refused.note!, /guests/i);
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, A.id));
    assert.equal(ok(await T.addPeopleToTeamspaces([guest.id], [open.id])).rows[0].status, "added");

    // Owner role goes through today's role change.
    me = admin;
    const owners = ok(await T.addPeopleToTeamspaces([custom.id], [orphan.id], "owner"));
    assert.deepEqual([owners.rows[0].status, owners.rows[0].note, await roleIn(orphan, custom)], ["added", undefined, "owner"]);

    // Limits.
    const many = Array.from({ length: 51 }, () => crypto.randomUUID());
    assert.equal(err(await T.addPeopleToTeamspaces(many, [open.id])), "Pick up to 50 people at a time.");
    assert.equal(err(await T.addPeopleToTeamspaces([mem.id], many.slice(0, 21))), "Pick up to 20 teamspaces at a time.");
    assert.equal(err(await T.archiveTeamspaces(many.slice(0, 21))), "Pick up to 20 teamspaces at a time.");

    // Bulk archive: today's archive for each; a foreign id stops everything before any change.
    assert.equal(err(await T.archiveTeamspaces([open.id, foreign.id])), "That teamspace doesn't exist.");
    assert.equal((await db.select().from(teamspaces).where(eq(teamspaces.id, open.id)))[0].archivedAt, null);
    assert.deepEqual(ok(await T.archiveTeamspaces([open.id, priv.id])), { archived: 2, already: 0 });
    assert.deepEqual(ok(await T.archiveTeamspaces([open.id])), { archived: 0, already: 1 });
    assert.deepEqual(ok(await T.listAllTeamspaces({ state: "archived" })).teamspaces.map((t) => t.id).sort(), [open.id, priv.id].sort());
    assert.equal((await lines("org.teamspace")).filter((l) => (l.detail as { archived?: boolean }).archived).length, 2);
  } finally {
    const ws = [A.id, B.id];
    await purgeAuditLog(db, ws);
    await db.delete(pages).where(inArray(pages.workspaceId, ws));
    const spaces = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, ws))).map((t) => t.id);
    await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, spaces));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ws));
    await db.delete(users).where(inArray(users.workspaceId, ws));
    await db.delete(orgRoles).where(inArray(orgRoles.workspaceId, ws));
    await db.delete(workspaces).where(inArray(workspaces.id, ws));
  }
});
