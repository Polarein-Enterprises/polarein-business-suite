/*
 * 7.7 phase 5: nobody is told about a page they can't open, from any caller of notify; the delivery evaluator re-checks; the
 * assignment loop (row_person_state) baselines silently, folds a bulk edit into one item and only tells people who can open the row;
 * the purge keeps unread items and open reviews. Run alone: pnpm exec tsx --env-file=.env --test src/server/notify-access.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { databaseProps, follows, notifications, pageShares, pages, rowPersonState, teamspaceMembers } from "./db/schema";
import { makeWorld } from "./notify-world.test";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("notify access: no alert for a page the person can't open; assignment loop; purge", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld("notify-access");
  const { db, sql: s, A, B, root, alice, bob, carol, P } = w;
  const { notify, evaluateDelivery, canOpenPage } = await import("./notify");
  const { assignmentTick, purgeNotifications } = await import("../../server/notify-events");
  try {
    const base = { workspaceId: A.id, event: "mention.created" as const, actorId: root.id };
    const told = async (userId: string, pageId: string, n: string) => (await notify(s, { ...base, userId, pageId, sourceId: n })).ok;

    // teamspace members yes, a member outside the private teamspace no, another organisation no
    assert.equal(await told(bob.id, P.id, "t:1"), true);
    assert.deepEqual(await notify(s, { ...base, userId: carol.id, pageId: P.id, sourceId: "t:2" }), { ok: false, skipped: "no_access" });
    assert.deepEqual(await notify(s, { ...base, userId: w.stranger.id, pageId: P.id, sourceId: "t:3" }), { ok: false, skipped: "inactive" });
    assert.deepEqual(await notify(s, { ...base, workspaceId: B.id, userId: bob.id, pageId: P.id, sourceId: "t:4" }), { ok: false, skipped: "inactive" });
    assert.equal((await w.unread(carol.id)).length, 0);

    // a direct share gives access, an expired one does not, trashed pages give none
    const share = await db.insert(pageShares).values({ pageId: P.id, userId: carol.id, level: "view", createdBy: root.id }).returning().then((r) => r[0]);
    assert.equal(await told(carol.id, P.id, "t:5"), true);
    await db.update(pageShares).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(pageShares.id, share.id));
    assert.equal(await told(carol.id, P.id, "t:6"), false, "expired share");
    await db.update(pageShares).set({ expiresAt: null }).where(eq(pageShares.id, share.id));

    // a restricted child: the share on its parent and the teamspace role stop at it; owners keep it
    const child = await w.page({ parentId: P.id, title: "ZZ Restricted", accessRestricted: true, position: "a1" });
    assert.equal(await canOpenPage(s, carol.id, child.id), false);
    assert.equal(await canOpenPage(s, bob.id, child.id), false);
    assert.equal(await canOpenPage(s, root.id, child.id), true);
    await db.insert(pageShares).values({ pageId: child.id, userId: bob.id, level: "view", createdBy: root.id });
    assert.equal(await canOpenPage(s, bob.id, child.id), true, "a share on the restricted page itself opens it");

    const trashed = await w.page({ title: "ZZ Trashed", deletedAt: new Date(), position: "a2" });
    assert.equal(await told(bob.id, trashed.id, "t:7"), false);

    // the evaluator re-checks: bob loses the teamspace after his alert was written but before it was planned
    const [raw] = await db.insert(notifications).values({ workspaceId: A.id, userId: bob.id, pageId: P.id, kind: "mention", sourceId: "late:1" }).returning();
    await db.delete(teamspaceMembers).where(and(eq(teamspaceMembers.userId, bob.id), eq(teamspaceMembers.teamspaceId, w.ts.id)));
    await evaluateDelivery(s, { ids: [raw.id] });
    assert.equal((await db.select().from(notifications).where(eq(notifications.id, raw.id)))[0].deliveryState, "skipped");
    await db.insert(teamspaceMembers).values({ teamspaceId: w.ts.id, userId: bob.id, role: "member", sidebarPosition: "a0" });

    // ---- assignment loop ----
    const [table] = await db.insert(pages).values({ workspaceId: A.id, teamspaceId: w.ts.id, createdBy: root.id, position: "t0", title: "ZZ Tasks", kind: "database" }).returning();
    const [prop] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Assignee", type: "person", position: "a0" } as never).returning();
    const row = (title: string, who: string[], extra: Partial<typeof pages.$inferInsert> = {}) =>
      db.insert(pages).values({ workspaceId: A.id, teamspaceId: w.ts.id, parentId: table.id, createdBy: root.id, lastEditedBy: root.id, position: `r${Math.random()}`, title, props: { [prop.id]: who }, ...extra }).returning().then((r) => r[0]);
    const old = await row("ZZ old row", [bob.id], { createdAt: new Date(Date.now() - 3_600_000) });
    const fresh = await row("ZZ fresh row", [bob.id]);
    const noTable = await row("ZZ row for carol", [carol.id]);
    assert.equal(await assignmentTick(s), 1, "the fresh row alerts bob; the old row is baselined silently; carol can't open the row");
    assert.equal((await w.unread(bob.id)).filter((n) => n.kind === "assignment").length, 1);
    assert.equal((await w.unread(carol.id)).filter((n) => n.kind === "assignment").length, 0);
    assert.equal((await db.select().from(rowPersonState).where(eq(rowPersonState.pageId, old.id))).length, 1);
    assert.equal(await assignmentTick(s), 0, "a second pass finds nothing new");
    assert.equal((await db.select().from(follows).where(and(eq(follows.userId, bob.id), eq(follows.pageId, fresh.id))))[0]?.reason, "assigned");
    // an edit on the old row alerts the person added only, and never the person who did it
    await db.update(pages).set({ props: { [prop.id]: [bob.id, alice.id] }, lastEditedBy: bob.id }).where(eq(pages.id, old.id));
    assert.equal(await assignmentTick(s), 1);
    assert.equal((await w.unread(alice.id)).filter((n) => n.kind === "assignment").length, 1);
    await db.update(pages).set({ props: { [prop.id]: [bob.id, alice.id, root.id] }, lastEditedBy: root.id }).where(eq(pages.id, old.id));
    await assignmentTick(s);
    assert.equal((await w.unread(root.id)).length, 0, "own action");
    // twelve rows given to alice in one edit fold into the item she already has from the same person in the same table (1 + 12)
    const many = [];
    for (let i = 0; i < 12; i++) many.push(await row(`ZZ bulk ${i}`, [], { createdAt: new Date(Date.now() - 3_600_000) }));
    await assignmentTick(s); // baseline
    await db.update(pages).set({ props: { [prop.id]: [alice.id] }, lastEditedBy: bob.id }).where(sql`${pages.id} in (${sql.join(many.map((m) => sql`${m.id}`), sql`, `)})`);
    assert.equal(await assignmentTick(s), 12);
    const items = (await w.unread(alice.id)).filter((n) => n.kind === "assignment");
    assert.equal(items.length, 1);
    assert.equal(items[0].groupCount, 13);
    assert.equal((items[0].params.target_ids as string[]).length, 13);
    void noTable;

    // ---- purge ----
    const day = 86_400_000;
    const mk = (id: string, extra: Record<string, unknown>) => db.insert(notifications).values({ workspaceId: A.id, userId: alice.id, kind: "mention", sourceId: id, ...extra } as never);
    await mk("p:old-read", { readAt: new Date(Date.now() - 100 * day) });
    await mk("p:new-read", { readAt: new Date(Date.now() - 10 * day) });
    await mk("p:old-unread", { createdAt: new Date(Date.now() - 200 * day) });
    await mk("p:old-archived", { readAt: new Date(Date.now() - 40 * day), archivedAt: new Date(Date.now() - 40 * day) });
    await mk("p:new-archived", { readAt: new Date(Date.now() - 5 * day), archivedAt: new Date(Date.now() - 5 * day) });
    await mk("p:open-review", { kind: "review", reviewState: "open", readAt: new Date(Date.now() - 100 * day) });
    assert.equal(await purgeNotifications(s), 2);
    const left = (await w.unread(alice.id)).map((n) => n.sourceId);
    for (const id of ["p:new-read", "p:old-unread", "p:new-archived", "p:open-review"]) assert.ok(left.includes(id), id);
    for (const id of ["p:old-read", "p:old-archived"]) assert.ok(!left.includes(id), id);
  } finally {
    await w.cleanup();
  }
});
