/*
 * 7.6 phase 5 (AC-2, AC-3): Browse, Join, Ask, Grant, Dismiss and the default member level.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/teamspace-join.db.test.ts
 * Own workspaces "ZZ ts-join A/B", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray, sql } from "drizzle-orm";
import { auditLog, formRateLimits, notifications, pages, teamspaceJoinRequests, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("teamspace join: open join, closed ask and answer, private invisible, guest refused, rate limit, member level", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db")>("db/index");
  const J = load<typeof import("./teamspace-join-actions")>("teamspace-join-actions");
  const P = load<typeof import("./pages")>("pages");
  const [A] = await db.insert(workspaces).values({ name: "ZZ ts-join A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ ts-join B" }).returning();
  const ids: string[] = [];
  try {
    const tag = Date.now();
    const person = (ws: string, name: string, role: "owner" | "admin" | "member" | "guest" = "member") =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const ts = (ws: string, name: string, visibility: "open" | "closed" | "private", by: string) =>
      db.insert(teamspaces).values({ workspaceId: ws, name: `ZZ ${name} ${tag}`, visibility, createdBy: by }).returning().then((r) => r[0]);
    const root = await person(A.id, "root", "owner");
    const owner = await person(A.id, "tsowner");
    const joiner = await person(A.id, "joiner");
    const guest = await person(A.id, "guest", "guest");
    const other = await person(B.id, "other", "owner");
    const open = await ts(A.id, "open", "open", root.id);
    const closed = await ts(A.id, "closed", "closed", root.id);
    const priv = await ts(A.id, "private", "private", root.id);
    const foreign = await ts(B.id, "foreign", "open", other.id);
    await db.insert(teamspaceMembers).values({ teamspaceId: closed.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    const page = await db.insert(pages).values({ workspaceId: A.id, createdBy: root.id, position: "a0", title: "ZZ anchor", teamspaceId: closed.id }).returning().then((r) => r[0]);
    const pageOpen = await db.insert(pages).values({ workspaceId: A.id, createdBy: root.id, position: "a0", title: "ZZ open page", teamspaceId: open.id }).returning().then((r) => r[0]);
    ids.push(open.id, closed.id, priv.id, foreign.id);

    // Browse: open and closed only, never private or another organisation's; guests get nothing.
    me = joiner;
    assert.deepEqual((await J.browseTeamspaces()).map((r) => r.id).sort(), [open.id, closed.id].sort());
    me = guest;
    assert.deepEqual(await J.browseTeamspaces(), []);

    // Open: Join in one click, as a Member; a second Join is a conflict; the audit line exists.
    me = joiner;
    assert.deepEqual(await J.joinTeamspace(open.id), { ok: true, data: undefined });
    const [m] = await db.select().from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, open.id), eq(teamspaceMembers.userId, joiner.id)));
    assert.equal(m.role, "member");
    assert.equal((await J.joinTeamspace(open.id)).ok, false);
    assert.equal((await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, A.id), eq(auditLog.action, "teamspace.join")))).length, 1);

    // Identical refusals: private, closed (for Join), missing, another organisation's, not a uuid, and a guest.
    const refused = [priv.id, closed.id, crypto.randomUUID(), foreign.id, "nope"].map(async (id) => J.joinTeamspace(id));
    const msgs = new Set((await Promise.all(refused)).map((r) => (r.ok ? "ok" : r.error)));
    assert.deepEqual([...msgs], ["That teamspace isn't available to join."]);
    const askMsgs = new Set((await Promise.all([priv.id, open.id, crypto.randomUUID(), foreign.id, "nope"].map((id) => J.requestTeamspaceAccess(id, "hi")))).map((r) => (r.ok ? "ok" : r.error)));
    assert.deepEqual([...askMsgs], ["That teamspace isn't available to join."]);
    me = guest;
    for (const r of [await J.joinTeamspace(open.id), await J.requestTeamspaceAccess(closed.id, "")]) assert.deepEqual(r, { ok: false, error: "That teamspace isn't available to join." });
    assert.equal((await db.select().from(teamspaceMembers).where(eq(teamspaceMembers.userId, guest.id))).length, 0);

    // Closed: Ask notifies the teamspace owner; a repeat is refused; Join stays closed.
    const second = await person(A.id, "second");
    me = second;
    const asked = await J.requestTeamspaceAccess(closed.id, "please");
    assert.deepEqual(asked, { ok: true, data: { asked: 1 } });
    assert.equal((await J.browseTeamspaces()).find((t) => t.id === closed.id)?.asked, true);
    assert.equal((await J.requestTeamspaceAccess(closed.id, "again")).ok, false);
    const [rq] = await db.select().from(teamspaceJoinRequests).where(and(eq(teamspaceJoinRequests.teamspaceId, closed.id), eq(teamspaceJoinRequests.userId, second.id)));
    const notes = await db.select().from(notifications).where(and(eq(notifications.sourceId, `tsreq:${rq.id}`)));
    assert.deepEqual(notes.map((n) => [n.userId, n.kind, n.pageId]), [[owner.id, "teamspace_request", null]]);
    assert.equal((await db.select().from(teamspaceMembers).where(eq(teamspaceMembers.userId, second.id))).length, 0);

    // Only a manager answers; a plain member gets the same words as a missing request.
    me = joiner;
    const noManager = await J.resolveTeamspaceRequest(rq.id, true);
    const missing = await J.resolveTeamspaceRequest(crypto.randomUUID(), true);
    assert.deepEqual(noManager, missing);
    me = owner;
    assert.equal((await J.resolveTeamspaceRequest(rq.id, true)).ok, true);
    assert.equal((await db.select().from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, closed.id), eq(teamspaceMembers.userId, second.id)))).length, 1);
    assert.equal((await J.resolveTeamspaceRequest(rq.id, true)).ok, false); // already answered
    const [done] = await db.select().from(notifications).where(and(eq(notifications.sourceId, `tsreq:${rq.id}`)));
    assert.ok(done.archivedAt);
    assert.equal((await db.select().from(notifications).where(and(eq(notifications.userId, second.id), eq(notifications.sourceId, `tsgrant:${rq.id}`)))).length, 1);

    // Dismiss: no membership; another organisation's admin can't answer it.
    const third = await person(A.id, "third");
    me = third;
    await J.requestTeamspaceAccess(closed.id, "");
    const [rq2] = await db.select().from(teamspaceJoinRequests).where(and(eq(teamspaceJoinRequests.userId, third.id)));
    me = other;
    assert.equal((await J.resolveTeamspaceRequest(rq2.id, true)).ok, false);
    me = owner;
    assert.equal((await J.resolveTeamspaceRequest(rq2.id, false)).ok, true);
    assert.equal((await db.select().from(teamspaceMembers).where(eq(teamspaceMembers.userId, third.id))).length, 0);
    assert.equal((await db.select().from(teamspaceJoinRequests).where(eq(teamspaceJoinRequests.id, rq2.id)))[0].status, "dismissed");

    // Rate limit: the 31st Join in an hour is refused whatever the target.
    const spammer = await person(A.id, "spammer");
    me = spammer;
    const outcomes: string[] = [];
    for (let i = 0; i < 32; i++) outcomes.push((await J.joinTeamspace(priv.id)).ok ? "ok" : "no");
    const limited = await J.joinTeamspace(open.id);
    assert.deepEqual(limited, { ok: false, error: "Too many tries this hour. Try again later." });

    // Default level (AC-3): managers only; a cap lowers a Member, owners are unchanged, null changes nothing.
    me = joiner;
    assert.equal((await J.setTeamspaceMemberLevel(open.id, "comment")).ok, false);
    const levelOf = async (u: typeof root) => (await P.pageAccess(u, pageOpen.id))?.level ?? null;
    assert.equal(await levelOf(joiner), "edit"); // today: a Member edits
    me = root;
    assert.equal((await J.setTeamspaceMemberLevel(open.id, "comment")).ok, true);
    assert.equal(await levelOf(joiner), "comment");
    assert.equal((await J.setTeamspaceMemberLevel(open.id, "bogus")).ok, false);
    me = other;
    assert.equal((await J.setTeamspaceMemberLevel(open.id, null)).ok, false); // another organisation
    me = root;
    assert.equal((await J.setTeamspaceMemberLevel(open.id, null)).ok, true);
    assert.equal(await levelOf(joiner), "edit");
    assert.equal((await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, A.id), eq(auditLog.action, "teamspace.member_level")))).length, 2);
    assert.ok(outcomes.length === 32);
  } finally {
    const wsIds = [A.id, B.id];
    const pids = (await db.select({ id: pages.id }).from(pages).where(inArray(pages.workspaceId, wsIds))).map((r) => r.id);
    if (pids.length) await db.delete(notifications).where(inArray(notifications.pageId, pids));
    await db.delete(notifications).where(inArray(notifications.workspaceId, wsIds));
    await db.delete(pages).where(inArray(pages.workspaceId, wsIds));
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, wsIds))).map((t) => t.id);
    if (tsIds.length) {
      await db.delete(teamspaceJoinRequests).where(inArray(teamspaceJoinRequests.teamspaceId, tsIds));
      await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    }
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, wsIds));
    const uids = (await db.select({ id: users.id }).from(users).where(inArray(users.workspaceId, wsIds))).map((u) => u.id);
    if (uids.length) await db.delete(formRateLimits).where(sql`${formRateLimits.bucket} like any (array[${sql.join(uids.flatMap((u) => [sql`${"ts-join:" + u}`, sql`${"ts-request:" + u}`]), sql`, `)}])`);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.delete(auditLog).where(inArray(auditLog.workspaceId, wsIds));
      await tx.delete(users).where(inArray(users.workspaceId, wsIds));
      await tx.delete(workspaces).where(inArray(workspaces.id, wsIds));
    });
  }
});
