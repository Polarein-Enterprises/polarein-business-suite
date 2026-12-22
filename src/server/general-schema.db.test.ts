/*
 * 7.8 phase 0 schema against Postgres (skipped without DATABASE_URL; run alone with
 * pnpm exec tsx --env-file=.env --test src/server/general-schema.db.test.ts). Own workspace "ZZ general-schema", removed at the end.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import {
  invitations, invitationTeamspaces, onboardingState, serviceHeartbeats, setupState, teamspaces, users, workspaceExports, workspaces,
} from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const file = new URL("../../docs/migrations/7.8-general.sql", import.meta.url);

test("7.8 schema: file reruns, constraints, partial uniques, defaults, cascades", { skip, timeout: 60_000 }, async () => {
  const { db } = await import("./db");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ general-schema" }).returning();
  const fails = async (fn: () => Promise<unknown>, re: RegExp) => {
    await assert.rejects(fn(), (e: unknown) => {
      const c = (e as { cause?: { message?: string; constraint_name?: string } }).cause;
      return re.test(`${(e as Error).message} ${c?.message ?? ""} ${c?.constraint_name ?? ""}`);
    });
  };
  const beat = `zz-${crypto.randomUUID()}`;
  try {
    const { default: postgres } = await import("postgres");
    const raw = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    const count = async () => (await raw`select count(*)::int as n from pg_constraint`)[0].n as number;
    await raw.unsafe(readFileSync(file, "utf8"));
    const before = await count();
    await raw.unsafe(readFileSync(file, "utf8"));
    assert.equal(await count(), before, "a second run adds no constraint");
    await raw.end();

    // a database that holds a workspace is set up, and there is only ever one row
    const st = await db.select().from(setupState);
    assert.equal(st.length, 1);
    assert.equal(st[0].status, "complete");
    await fails(() => db.insert(setupState).values({}), /setup_state_singleton/);
    await fails(() => db.insert(setupState).values({ singleton: false }), /singleton_check/);
    await fails(() => db.update(setupState).set({ status: "x" as never }), /status_check/);

    assert.equal(ws.purgeAfter, null);
    const [u] = await db.insert(users).values({ workspaceId: ws.id, email: "zz-gs@example.com", name: "ZZ" }).returning();
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: "ZZ ts", createdBy: u.id }).returning();

    // invitations: one pending per address, lower case only, limits
    const base = { workspaceId: ws.id, email: "zz-inv@example.com", invitedBy: u.id, expiresAt: new Date(Date.now() + 864e5) };
    const hash = () => crypto.randomUUID();
    const [inv] = await db.insert(invitations).values({ ...base, tokenHash: hash() }).returning();
    assert.deepEqual([inv.role, inv.status, inv.sendCount, inv.emailStatus, inv.userId], ["member", "pending", 0, "not_sent", null]);
    await fails(() => db.insert(invitations).values({ ...base, tokenHash: hash() }), /invitations_pending_email/);
    await fails(() => db.insert(invitations).values({ ...base, email: "ZZ@example.com", tokenHash: hash() }), /email_check/);
    await fails(() => db.insert(invitations).values({ ...base, email: "zz2@example.com", tokenHash: inv.tokenHash }), /token_hash/);
    for (const [bad, re] of [
      [{ status: "x" }, /status_check/], [{ emailStatus: "queued" }, /email_status_check/], [{ sendCount: 6 }, /send_count_check/],
      [{ name: "n".repeat(81) }, /name_check/], [{ message: "m".repeat(501) }, /message_check/], [{ role: "client" }, /workspace_role/],
    ] as const) await fails(() => db.update(invitations).set(bad as never).where(eq(invitations.id, inv.id)), re);
    await db.update(invitations).set({ status: "revoked" }).where(eq(invitations.id, inv.id));
    await db.insert(invitations).values({ ...base, tokenHash: hash() }); // the address is free again

    await db.insert(invitationTeamspaces).values({ invitationId: inv.id, teamspaceId: ts.id });
    await fails(() => db.insert(invitationTeamspaces).values({ invitationId: inv.id, teamspaceId: ts.id }), /invitation_teamspaces_pair/);
    await fails(() => db.update(invitationTeamspaces).set({ role: "guest" as never }), /role_check/);

    // welcome state
    const [ob] = await db.insert(onboardingState).values({ userId: u.id }).returning();
    assert.deepEqual([ob.welcomeStatus, ob.currentStep, ob.completedSteps, ob.dismissedTips], ["pending", "profile", [], []]);
    await fails(() => db.insert(onboardingState).values({ userId: u.id }), /onboarding_state_user/);
    await fails(() => db.update(onboardingState).set({ welcomeStatus: "x" as never }).where(eq(onboardingState.userId, u.id)), /welcome_status_check/);
    await fails(() => db.update(onboardingState).set({ dismissedTips: Array(101).fill("t") }).where(eq(onboardingState.userId, u.id)), /dismissed_tips_check/);

    // exports: one queued or running per workspace, no paths
    const [ex] = await db.insert(workspaceExports).values({ workspaceId: ws.id, requestedBy: u.id }).returning();
    assert.equal(ex.status, "queued");
    await fails(() => db.insert(workspaceExports).values({ workspaceId: ws.id, status: "running" }), /workspace_exports_one_active/);
    await fails(() => db.update(workspaceExports).set({ status: "x" as never }).where(eq(workspaceExports.id, ex.id)), /status_check/);
    for (const fileName of ["../x", "a\\b"]) await fails(() => db.update(workspaceExports).set({ fileName }).where(eq(workspaceExports.id, ex.id)), /file_name_check/);
    await db.update(workspaceExports).set({ status: "ready", fileName: "abc.tar.gz", bytes: 5_000_000_000 }).where(eq(workspaceExports.id, ex.id));
    await db.insert(workspaceExports).values({ workspaceId: ws.id });

    await db.insert(serviceHeartbeats).values({ name: beat });
    await fails(() => db.insert(serviceHeartbeats).values({ name: beat }), /service_heartbeats_pkey/);

    // cascades: a teamspace takes its invitation rows, a person's rows stay with the reference cleared
    await db.delete(teamspaces).where(eq(teamspaces.id, ts.id));
    assert.equal((await db.select().from(invitationTeamspaces).where(eq(invitationTeamspaces.invitationId, inv.id))).length, 0);
    await db.delete(users).where(eq(users.id, u.id));
    assert.equal((await db.select().from(onboardingState).where(eq(onboardingState.userId, u.id))).length, 0);
    assert.equal((await db.select().from(invitations).where(eq(invitations.id, inv.id)))[0].invitedBy, null);
  } finally {
    await db.delete(serviceHeartbeats).where(eq(serviceHeartbeats.name, beat)).catch(() => {});
    await db.execute(sql`delete from teamspaces where workspace_id = ${ws.id}`).catch(() => {});
    await db.execute(sql`delete from users where workspace_id = ${ws.id}`).catch(() => {});
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch((e) => console.error("cleanup", e));
    assert.equal((await db.select().from(invitations).where(eq(invitations.workspaceId, ws.id))).length, 0);
  }
});
