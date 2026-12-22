/*
 * 7.6 phase 0 schema against Postgres (skipped without DATABASE_URL; run alone with
 * pnpm exec tsx --env-file=.env --test src/server/access-schema.db.test.ts). Own workspace "ZZ access-schema", purged at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { auditLog, clientCompanies, databaseProps, orgRoles, pageShares, pages, shareLinks, teams, teamspaces, users, viewShares, workspaces, teamspaceJoinRequests } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("7.6 schema: constraints, defaults, append-only audit log, purge flag", { skip, timeout: 60_000 }, async () => {
  const { db } = await import("./db");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ access-schema" }).returning();
  const fails = async (fn: () => Promise<unknown>, re?: RegExp) => {
    await assert.rejects(fn(), (e: unknown) => {
      const c = (e as { cause?: { message?: string; constraint_name?: string } }).cause;
      return !re || re.test(`${(e as Error).message} ${c?.message ?? ""} ${c?.constraint_name ?? ""}`);
    });
  };
  try {
    const [u] = await db.insert(users).values({ workspaceId: ws.id, email: "zz-as@example.com", name: "ZZ" }).returning();
    // defaults reproduce today
    assert.equal(u.clientCompanyId, null);
    assert.equal(u.customRoleId, null);
    const [team] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ t" }).returning();
    assert.equal(team.kind, "members");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: "ZZ ts", createdBy: u.id }).returning();
    assert.equal(ts.memberLevel, null);
    const [pg] = await db.insert(pages).values({ workspaceId: ws.id, title: "ZZ p", ownerId: u.id, createdBy: u.id, position: "a0" } as never).returning();
    const [sh] = await db.insert(pageShares).values({ pageId: pg.id, userId: u.id, level: "view", createdBy: u.id }).returning();
    assert.deepEqual(sh.clientActions, []);
    assert.equal(sh.batchId, null);
    const [prop] = await db.insert(databaseProps).values({ databasePageId: pg.id, name: "ZZ", type: "text", position: "a0" } as never).returning();
    assert.deepEqual(prop.hiddenFrom, []);
    const [lk] = await db.insert(shareLinks).values({ token: `zz${Date.now()}`, pageId: pg.id, level: "view", createdBy: u.id }).returning();
    assert.equal(lk.viewCount, 0);
    assert.equal(lk.lastViewedAt, null);

    // constraints
    await fails(() => db.update(teams).set({ kind: "bogus" as never }).where(eq(teams.id, team.id)), /teams_kind_check/);
    await fails(() => db.update(pageShares).set({ clientActions: ["delete"] as never }).where(eq(pageShares.id, sh.id)), /client_actions_check/);
    await fails(() => db.update(databaseProps).set({ hiddenFrom: ["admin"] as never }).where(eq(databaseProps.id, prop.id)), /hidden_from_check/);
    await fails(() => db.insert(orgRoles).values({ workspaceId: ws.id, name: "ZZ r", capabilities: ["owner"] as never }), /capabilities_check/);
    const [role] = await db.insert(orgRoles).values({ workspaceId: ws.id, name: "ZZ r", capabilities: ["view_audit"] }).returning();
    await fails(() => db.insert(orgRoles).values({ workspaceId: ws.id, name: "zz R" }), /org_roles_ws_name/);
    await fails(() => db.update(users).set({ customRoleId: role.id, role: "admin" }).where(eq(users.id, u.id)), /custom_role_member_only/);
    await db.update(users).set({ customRoleId: role.id }).where(eq(users.id, u.id)); // member: ok
    const [co] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Co" }).returning();
    await fails(() => db.insert(clientCompanies).values({ workspaceId: ws.id, name: "zz co" }), /client_companies_ws_name/);
    await fails(() => db.insert(clientCompanies).values({ workspaceId: ws.id, name: "" }), /name_check/);
    await db.update(users).set({ clientCompanyId: co.id }).where(eq(users.id, u.id));
    await db.delete(clientCompanies).where(eq(clientCompanies.id, co.id)); // set null
    assert.equal((await db.select().from(users).where(eq(users.id, u.id)))[0].clientCompanyId, null);
    await fails(() => db.insert(viewShares).values({ workspaceId: ws.id, viewId: crypto.randomUUID(), createdBy: u.id }), /view_shares_one_principal|violates/);
    await fails(() => db.insert(teamspaceJoinRequests).values({ teamspaceId: ts.id, userId: u.id, status: "x" as never }), /status_check/);
    await db.insert(teamspaceJoinRequests).values({ teamspaceId: ts.id, userId: u.id });
    await fails(() => db.insert(teamspaceJoinRequests).values({ teamspaceId: ts.id, userId: u.id }), /pending/);

    // audit log: append-only
    const [a] = await db.insert(auditLog).values({ workspaceId: ws.id, actorId: u.id, pageId: pg.id, action: "zz.test", actorLabel: "ZZ", targetType: "page", targetId: pg.id, targetLabel: "ZZ p" }).returning();
    await fails(() => db.update(auditLog).set({ action: "zz.changed" }).where(eq(auditLog.id, a.id)), /append-only/);
    await fails(() => db.update(auditLog).set({ detail: { x: 1 } }).where(eq(auditLog.id, a.id)), /append-only/);
    await fails(() => db.update(auditLog).set({ actorLabel: "Other" }).where(eq(auditLog.id, a.id)), /append-only/);
    await fails(() => db.update(auditLog).set({ actorId: crypto.randomUUID() }).where(eq(auditLog.id, a.id)));
    await fails(() => db.delete(auditLog).where(eq(auditLog.id, a.id)), /append-only/);
    // foreign-key nulling still works: deleting the page nulls page_id
    await db.delete(pages).where(eq(pages.id, pg.id));
    const [a2] = await db.select().from(auditLog).where(eq(auditLog.id, a.id));
    assert.equal(a2.pageId, null);
    assert.equal(a2.actorId, u.id);
    // purge flag allows delete, only inside the transaction
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.delete(auditLog).where(eq(auditLog.workspaceId, ws.id));
    });
    assert.equal((await db.select().from(auditLog).where(eq(auditLog.workspaceId, ws.id))).length, 0);
    const [a3] = await db.insert(auditLog).values({ workspaceId: ws.id, action: "zz.again" }).returning();
    await fails(() => db.delete(auditLog).where(eq(auditLog.id, a3.id)), /append-only/); // flag did not leak
  } finally {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.delete(auditLog).where(eq(auditLog.workspaceId, ws.id));
      await tx.execute(sql`delete from teamspace_join_requests where teamspace_id in (select id from teamspaces where workspace_id = ${ws.id})`);
      await tx.delete(orgRoles).where(eq(orgRoles.workspaceId, ws.id));
      await tx.execute(sql`delete from page_shares where page_id in (select id from pages where workspace_id = ${ws.id})`);
      await tx.delete(pages).where(eq(pages.workspaceId, ws.id));
      await tx.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
      await tx.delete(teams).where(eq(teams.workspaceId, ws.id));
      await tx.execute(sql`update users set custom_role_id = null where workspace_id = ${ws.id}`);
      await tx.delete(orgRoles).where(eq(orgRoles.workspaceId, ws.id));
      await tx.delete(users).where(eq(users.workspaceId, ws.id));
      await tx.delete(workspaces).where(eq(workspaces.id, ws.id));
    }).catch((e) => console.error("cleanup", e));
  }
});
