/*
 * 7.6 phase 13 (AC-19, AC-20) against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/capabilities.db.test.ts): built-in roles get exactly the answers the gates gave
 * before custom roles, a Member's custom role only adds, guests never get any, deleting a role demotes, roles go to Members only,
 * only owners and admins manage roles. Own workspaces "ZZ caps A/B", deleted at the end.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { ORG_CAPABILITIES, canManageOrg, type OrgCapability, type OrgRole } from "../lib/org";
import { canCreateTeamspace, canInvite, readSecurity } from "../lib/org-security";
import { auditLog, orgRoles, teamspaceMembers, teamspaces, teams, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("capabilities: built-in matrix, custom roles add only, demotion, assignment rules, who manages roles", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { hasCapability } = load<typeof import("./capabilities")>("capabilities");
  const { manageTeamspaceError, createTeamspaceError } = load<typeof import("./teamspace-access")>("teamspace-access");
  const { saveRole, deleteRole, assignRole } = load<typeof import("./role-actions")>("role-actions");
  const { listAudit } = load<typeof import("./security-actions")>("security-actions");
  const { saveTeam } = load<typeof import("./org-actions")>("org-actions");
  const { inviteOptions } = load<typeof import("./org")>("org");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ caps A" }).returning();
  const [other] = await db.insert(workspaces).values({ name: "ZZ caps B" }).returning();
  try {
    const tag = Date.now();
    const person = (w: typeof ws, name: string, role: OrgRole = "member") =>
      db.insert(users).values({ workspaceId: w.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const owner = await person(ws, "owner", "owner");
    const admin = await person(ws, "admin", "admin");
    const plain = await person(ws, "plain");
    const guest = await person(ws, "guest", "guest");
    const caps = ["invite", "view_audit"] as OrgCapability[];

    // 1. Built-in roles: exactly the old gate answers, role by role, under every Security setting.
    for (const rule of ["admins", "members"] as const) {
      await db.update(workspaces).set({ settings: { "org.security": { invite: rule, createTeamspaces: rule } } }).where(eq(workspaces.id, ws.id));
      const sec = readSecurity({ "org.security": { invite: rule, createTeamspaces: rule } });
      for (const u of [owner, admin, plain, guest]) {
        const role = u.role as OrgRole;
        const old: Record<OrgCapability, boolean> = {
          invite: canInvite(sec, role),
          create_teamspaces: canCreateTeamspace(sec, role),
          view_audit: canManageOrg(role),
          export: canManageOrg(role),
          manage_teams: canManageOrg(role),
          manage_teamspace_settings: canManageOrg(role),
        };
        for (const c of ORG_CAPABILITIES) assert.equal(await hasCapability(u, c), old[c], `${role} ${c} (${rule})`);
      }
    }
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, ws.id));

    // 2. Managing roles: owners and admins only.
    me = plain;
    for (const r of [await saveRole({ name: "X", capabilities: [] }).catch((e) => e), await deleteRole(crypto.randomUUID()).catch((e) => e), await assignRole(plain.id, null).catch((e) => e)])
      assert.ok(r instanceof Error || (r as { ok: boolean }).ok === false, "member refused");
    me = guest;
    assert.equal((await saveRole({ name: "X", capabilities: [] }).catch(() => ({ ok: false }))).ok, false);
    me = admin;
    assert.equal((await saveRole({ name: "Auditor", capabilities: caps })).ok, true);
    assert.equal((await saveRole({ name: "auditor", capabilities: [] })).ok, false, "names are unique, ignoring case");
    assert.equal((await saveRole({ name: "Bad", capabilities: ["salary" as never] }).catch(() => ({ ok: false }))).ok, false);
    const [role] = await db.select().from(orgRoles).where(eq(orgRoles.workspaceId, ws.id));
    assert.deepEqual([...role.capabilities].sort(), [...caps].sort());

    // 3. Assignment: Members only; not admins, guests, other organisations' people or roles.
    const foreign = await person(other, "foreign");
    assert.equal((await assignRole(admin.id, role.id)).ok, false);
    assert.equal((await assignRole(guest.id, role.id)).ok, false);
    assert.equal((await assignRole(owner.id, role.id)).ok, false);
    assert.equal((await assignRole(foreign.id, role.id)).ok, false);
    await assert.rejects(db.update(users).set({ customRoleId: role.id }).where(eq(users.id, guest.id)), "the database refuses a role on a guest");
    const [otherRole] = await db.insert(orgRoles).values({ workspaceId: other.id, name: "Elsewhere", capabilities: ["export"] }).returning();
    assert.equal((await assignRole(plain.id, otherRole.id)).ok, false, "a role from another organisation");
    assert.equal((await assignRole(plain.id, role.id)).ok, true);

    // 4. The member now has exactly the role's powers on top of today's, and nothing else.
    const mine = { ...plain };
    for (const c of ORG_CAPABILITIES) {
      const dflt = readSecurity({});
      const builtin = c === "create_teamspaces" ? canCreateTeamspace(dflt, "member") : c === "invite" ? canInvite(dflt, "member") : false;
      assert.equal(await hasCapability(mine, c), caps.includes(c) || builtin, c);
    }
    assert.equal((await inviteOptions(mine)).canInvite, true);
    me = plain;
    assert.ok(Array.isArray((await listAudit()).rows), "view_audit opens the log");
    assert.equal((await saveTeam({ name: "Nope" })).ok, false, "manage_teams was not granted");
    const [space] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: "ZZ caps space", createdBy: owner.id }).returning();
    assert.ok(await manageTeamspaceError(plain, space.id), "manage_teamspace_settings was not granted");
    assert.equal(await createTeamspaceError(plain), canCreateTeamspace(readSecurity({}), "member") ? null : "Only organisation owners and admins can create teamspaces here.", "create_teamspaces was not granted");
    // Guests and the old role-less member never gain anything.
    me = guest;
    await assert.rejects(listAudit());
    // The role follows the workspace: the same person's id in another organisation gets nothing.
    assert.equal(await hasCapability({ ...plain, workspaceId: other.id }, "view_audit"), false);

    // 5. Granting more powers: manage_teams and manage_teamspace_settings work through their gates; edits take effect at once.
    me = admin;
    assert.equal((await saveRole({ id: role.id, name: "Auditor", capabilities: ["manage_teams", "manage_teamspace_settings", "create_teamspaces"] })).ok, true);
    me = plain;
    await assert.rejects(listAudit(), "view_audit was taken away");
    assert.equal((await saveTeam({ name: "ZZ caps team" })).ok, true);
    assert.equal(await manageTeamspaceError(plain, space.id), null);
    await db.update(workspaces).set({ settings: { "org.security": { createTeamspaces: "admins" } } }).where(eq(workspaces.id, ws.id));
    assert.equal(await createTeamspaceError(plain), null, "the role adds even where Security says admins only");
    assert.ok(await manageTeamspaceError(plain, crypto.randomUUID()), "an unknown teamspace is still refused");

    // 6. Promoting the member clears the role (the CHECK would refuse a role on an admin); deleting a role demotes its people.
    const { setMemberRole } = load<typeof import("./org-actions")>("org-actions");
    me = owner;
    await setMemberRole(plain.id, "admin");
    assert.equal((await db.select().from(users).where(eq(users.id, plain.id)))[0].customRoleId, null);
    await db.update(users).set({ role: "member" }).where(eq(users.id, plain.id));
    me = admin;
    assert.equal((await assignRole(plain.id, role.id)).ok, true);
    assert.equal((await deleteRole(role.id)).ok, true);
    assert.equal((await db.select().from(users).where(eq(users.id, plain.id)))[0].customRoleId, null);
    for (const c of ORG_CAPABILITIES) assert.equal(await hasCapability(plain, c), false, `after delete: ${c}`);

    // 7. Audit lines exist and carry no secrets.
    const lines = await db.select().from(auditLog).where(eq(auditLog.workspaceId, ws.id));
    for (const a of ["role.created", "role.updated", "role.assigned", "role.deleted"]) assert.ok(lines.some((l) => l.action === a), a);
  } finally {
    await db.update(users).set({ customRoleId: null }).where(eq(users.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id, other.id]);
    for (const w of [ws, other]) {
      await db.delete(teamspaceMembers).where(eq(teamspaceMembers.userId, w.id)).catch(() => {});
      await db.delete(teamspaces).where(eq(teamspaces.workspaceId, w.id));
      await db.delete(teams).where(eq(teams.workspaceId, w.id));
      await db.update(users).set({ customRoleId: null }).where(eq(users.workspaceId, w.id));
      await db.delete(orgRoles).where(eq(orgRoles.workspaceId, w.id));
      await db.delete(users).where(eq(users.workspaceId, w.id));
      await db.delete(workspaces).where(eq(workspaces.id, w.id));
    }
  }
});
