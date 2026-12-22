/*
 * 7.8 GP-8: the welcome flow service. Skipped without DATABASE_URL; run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/general/welcome.db.test.ts
 * Own workspaces "ZZ welcome A/B", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray } from "drizzle-orm";
import { auditLog, onboardingState, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";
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

test("welcome: own row only, resume, skip, replay, tips, teamspaces as Browse", { skip, timeout: 120_000 }, async () => {
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  const { db } = load<typeof import("../db")>("db/index");
  // The signed-in person is read fresh each time, as a new request would.
  const current = async () => (await db.select().from(users).where(eq(users.id, me.id)))[0];
  const getWorkspace = async (id: string) => (await db.select().from(workspaces).where(eq(workspaces.id, id)))[0];
  stub("./session", { getCurrentUser: current, getSignedInUser: current, getBaseUser: current, getWorkspace });
  const W = load<typeof import("./welcome-actions")>("general/welcome-actions");
  const S = load<typeof import("./welcome")>("general/welcome");
  const J = load<typeof import("../teamspace-join-actions")>("teamspace-join-actions");

  const tag = Date.now();
  const photo = `/api/files/${crypto.randomUUID()}`;
  const [A] = await db.insert(workspaces).values({ name: "ZZ welcome A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ welcome B" }).returning();
  try {
    const person = (ws: string, name: string, role: User["role"] = "member") =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name: `ZZ ${name}`, role }).returning().then((r) => r[0]);
    const [owner, admin, mem, old, guest, otherAdmin] = [await person(A.id, "owner", "owner"), await person(A.id, "admin", "admin"), await person(A.id, "mem"), await person(A.id, "old"), await person(A.id, "guest", "guest"), await person(B.id, "other", "admin")];
    for (const [ws, by, name, visibility] of [[A.id, owner.id, "open", "open"], [A.id, owner.id, "closed", "closed"], [A.id, owner.id, "private", "private"], [B.id, otherAdmin.id, "foreign", "open"]] as const)
      await db.insert(teamspaces).values({ workspaceId: ws, name: `ZZ ${name} ${tag}`, visibility, createdBy: by });
    const row = async (u: User) => (await db.select().from(onboardingState).where(eq(onboardingState.userId, u.id)))[0];
    // Only invitations make rows; guests get one here to prove they are still never sent to the flow.
    for (const u of [mem, admin, guest, otherAdmin]) await db.insert(onboardingState).values({ userId: u.id });

    // No row: finished. Nothing to save, nothing changes.
    me = old;
    let state = await W.getWelcome();
    assert.deepEqual([state.due, state.status, state.tips.show], [false, "completed", false]);
    assert.equal((await W.saveWelcomeStep("profile", { name: "ZZ changed" })).ok, false);
    assert.equal((await W.finishWelcome("skipped")).ok, true);
    assert.equal((await W.dismissTip("sidebar_favorites")).ok, true);
    assert.equal(await row(old), undefined);
    assert.equal(await S.welcomeDue(old), false);

    // Guests are never sent there, cannot save or replay, and browse nothing.
    me = guest;
    state = await W.getWelcome();
    assert.deepEqual([state.due, state.status, state.tips.show], [false, "completed", false]);
    assert.equal((await W.saveWelcomeStep("profile", { name: "ZZ g2" })).ok, false);
    assert.equal((await W.resetWelcome()).ok, false);
    assert.deepEqual(await W.getWelcomeTeamspaces(), []);

    // A new member: due, saves step by step and resumes where they left off.
    me = mem;
    state = await W.getWelcome();
    assert.deepEqual([state.due, state.status, state.step, state.tips.show], [true, "pending", "profile", true]);
    assert.equal((await W.saveWelcomeStep("profile", { name: "" })).ok, false);
    assert.deepEqual(await W.saveWelcomeStep("profile", { name: "ZZ Priya" }), { ok: true, data: { next: "region" } });
    await db.update(users).set({ settings: { avatarUrl: photo, "ui.theme": "dark" } }).where(eq(users.id, mem.id));
    assert.equal((await W.saveWelcomeStep("region", { timeZone: "Mars/Base" })).ok, false);
    assert.equal((await W.saveWelcomeStep("region", { language: "xx" })).ok, false);
    assert.equal((await W.saveWelcomeStep("region", { language: "en", timeZone: "Europe/London", dateFormat: "dmy", timeFormat: "12h" })).ok, true);
    state = await W.getWelcome();
    assert.deepEqual([state.status, state.step, state.completedSteps, state.name], ["in_progress", "teamspaces", ["profile", "region"], "ZZ Priya"]);
    assert.deepEqual(state.mine, { language: "en", timeZone: "Europe/London", dateFormat: "dmy", timeFormat: "12h" });
    assert.equal(state.avatarUrl, photo);
    assert.equal((await W.saveWelcomeStep("region", { language: "", timeZone: "" })).ok, true); // "" follows the workspace again
    assert.deepEqual((await current()).settings, { avatarUrl: photo, "ui.theme": "dark", "tables.dateFormat": "dmy", "tables.timeFormat": "12h" });
    assert.equal((await row(admin)).welcomeStatus, "pending", "nobody else's row moved");
    assert.equal((await row(otherAdmin)).welcomeStatus, "pending");

    // Step 3 is Browse's open list, and joining is the existing action.
    const listed = await W.getWelcomeTeamspaces();
    assert.deepEqual(listed, (await J.browseTeamspaces()).filter((t) => t.visibility === "open"));
    assert.deepEqual(listed.map((t) => t.name), [`ZZ open ${tag}`]);

    // The workspace switch stops the redirect, not the saved progress.
    await db.update(workspaces).set({ settings: { "welcome.enabled": false } }).where(eq(workspaces.id, A.id));
    assert.equal(await S.welcomeDue(await current()), false);
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, A.id));

    // Skip is safe to call twice; then the flow is closed.
    assert.equal((await W.finishWelcome("skipped")).ok, true);
    const finished = (await row(mem)).welcomeFinishedAt;
    assert.equal((await W.finishWelcome("completed")).ok, true);
    assert.deepEqual([(await row(mem)).welcomeStatus, (await row(mem)).welcomeFinishedAt], ["skipped", finished]);
    assert.equal((await W.saveWelcomeStep("tour")).ok, false);

    // Tips: dismissed once, capped, hidden on request.
    await W.dismissTip("sidebar_favorites");
    await W.dismissTip("sidebar_favorites");
    assert.equal((await W.dismissTip("<b>")).ok, false);
    assert.deepEqual((await W.getWelcome()).tips, { show: true, dismissed: ["sidebar_favorites"] });
    await db.update(onboardingState).set({ dismissedTips: Array.from({ length: 100 }, (_, i) => `t${i}`) }).where(eq(onboardingState.userId, mem.id));
    assert.equal((await W.dismissTip("one_more")).ok, true);
    assert.equal((await row(mem)).dismissedTips.length, 100);
    await db.update(users).set({ settings: { "general.hideTips": true } }).where(eq(users.id, mem.id));
    assert.equal((await W.getWelcome()).tips.show, false);

    // Replay: back to step 1, also for someone who never had a row.
    assert.equal((await W.resetWelcome()).ok, true);
    assert.deepEqual([(await row(mem)).welcomeStatus, (await row(mem)).currentStep, (await row(mem)).completedSteps], ["pending", "profile", []]);
    me = old;
    assert.equal((await W.resetWelcome()).ok, true);
    assert.equal((await W.getWelcome()).due, true);
    assert.equal((await W.finishWelcome("completed")).ok, true);
    assert.equal((await row(old)).welcomeStatus, "completed");
  } finally {
    const ws = [A.id, B.id];
    await purgeAuditLog(db, ws);
    const spaces = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, ws))).map((t) => t.id);
    if (spaces.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, spaces));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ws));
    await db.delete(users).where(inArray(users.workspaceId, ws));
    await db.delete(workspaces).where(inArray(workspaces.id, ws));
    assert.equal((await db.select().from(auditLog).where(and(inArray(auditLog.workspaceId, ws)))).length, 0);
  }
});
