/*
 * 7.7 phase 5: notify core. Folding, dedupe, own action, muted, and the delivery evaluator (push and email per preferences, an
 * old-style insert still works and gets evaluated). Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/notify.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { follows, notificationPreferences, notifications, pushSubscriptions, workspaces } from "./db/schema";
import { makeWorld } from "./notify-world.test";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("notify: fold, dedupe, own action, muted, and delivery planning", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld("notify");
  const { db, sql: s, A, alice, bob, P } = w;
  const { notify, evaluateDelivery } = await import("./notify");
  try {
    const t0 = new Date();
    const assign = (n: number, at: Date) => notify(s, { workspaceId: A.id, userId: bob.id, event: "row.person_added", actorId: alice.id, pageId: P.id, sourceId: `a:${n}`, targetId: `00000000-0000-4000-8000-00000000000${n}`, groupKey: `assign:${alice.id}:tbl`, aimed: true, now: at });

    // folding: 3 in a minute make one item; a replay of a target does not count; a late one starts a new item
    const r1 = await assign(1, t0);
    assert.ok(r1.ok && !r1.folded);
    const r2 = await assign(2, new Date(t0.getTime() + 5_000));
    assert.ok(r2.ok && r2.folded);
    assert.deepEqual(await assign(2, new Date(t0.getTime() + 6_000)), { ok: false, skipped: "duplicate" });
    await assign(3, new Date(t0.getTime() + 10_000));
    let rows = await w.unread(bob.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].groupCount, 3);
    assert.equal((rows[0].params.target_ids as string[]).length, 3);
    assert.equal(rows[0].kind, "assignment");
    assert.equal(rows[0].category, "assignment");
    assert.equal(rows[0].isDirected, true);
    const late = await assign(4, new Date(t0.getTime() + 10_000 + 61_000));
    assert.ok(late.ok && !late.folded, "after 60 s of quiet a new item starts");
    assert.equal((await w.unread(bob.id)).length, 2);
    // the first alert is evaluated at once, a folding one holds its push 30 s (no device yet, so none)
    assert.equal(rows[0].deliveryState, "evaluated");

    // dedupe by source id, own action, content never stored
    const m = { workspaceId: A.id, userId: bob.id, event: "mention.created" as const, actorId: alice.id, pageId: P.id, sourceId: "m:1" };
    assert.ok((await notify(s, m)).ok);
    assert.deepEqual(await notify(s, m), { ok: false, skipped: "duplicate" });
    assert.deepEqual(await notify(s, { ...m, userId: alice.id, sourceId: "m:own" }), { ok: false, skipped: "own_action" });
    const mention = (await w.unread(bob.id)).find((r) => r.sourceId === "m:1")!;
    assert.equal(mention.params.title, "ZZ Brief");
    assert.equal(mention.detail, null);

    // muted: a comment is skipped, a mention (directed) is not
    await db.insert(follows).values({ workspaceId: A.id, userId: bob.id, pageId: P.id, mode: "muted", reason: "manual" });
    assert.deepEqual(await notify(s, { ...m, event: "comment.created", sourceId: "c:1" }), { ok: false, skipped: "muted" });
    assert.ok((await notify(s, { ...m, sourceId: "m:2" })).ok);
    assert.ok((await notify(s, { workspaceId: A.id, userId: bob.id, event: "row.person_added", actorId: alice.id, pageId: P.id, sourceId: "a:muted", aimed: true })).ok, "assignments are aimed at the person");
    await db.delete(follows).where(eq(follows.userId, bob.id));

    // an inactive person and another organisation get nothing
    assert.deepEqual(await notify(s, { ...m, userId: w.stranger.id, sourceId: "m:x" }), { ok: false, skipped: "inactive" });

    // ---- the evaluator ----
    const insertOld = (id: string, kind: string, extra: Record<string, unknown> = {}) =>
      db.insert(notifications).values({ workspaceId: A.id, userId: alice.id, actorId: bob.id, pageId: P.id, kind: kind as never, sourceId: id, ...extra } as never).returning().then((r) => r[0]);
    const evalOne = async (id: string) => { await evaluateDelivery(s, { ids: [id] }); return (await db.select().from(notifications).where(eq(notifications.id, id)))[0]; };

    // an old-style insert: new columns null, then planned. No device and no mail setup: nothing pending.
    const old = await insertOld("old:1", "sent_to_you");
    assert.equal(old.deliveryState, null);
    assert.equal(old.category, null);
    let e = await evalOne(old.id);
    assert.deepEqual([e.deliveryState, e.pushState, e.emailState], ["evaluated", "none", "none"]);

    // a device and the log mail setup, defaults: mention pushes at once and emails after 30 minutes; comment pushes, no email; update neither
    await db.insert(pushSubscriptions).values({ workspaceId: A.id, userId: alice.id, endpoint: `https://fcm.googleapis.com/x/${w.tag}`, p256dh: "p", authSealed: "a" });
    await db.update(workspaces).set({ settings: { email: { mode: "log" } } }).where(eq(workspaces.id, A.id));
    e = await evalOne((await insertOld("old:m", "mention")).id);
    assert.equal(e.pushState, "pending");
    assert.ok(Math.abs(e.pushAfter!.getTime() - Date.now()) < 5_000);
    assert.equal(e.emailState, "pending");
    assert.ok(Math.abs(e.emailDueAt!.getTime() - Date.now() - 30 * 60_000) < 5_000);
    e = await evalOne((await insertOld("old:c", "comment")).id);
    assert.deepEqual([e.pushState, e.emailState], ["pending", "none"]);
    e = await evalOne((await insertOld("old:u", "access_granted")).id);
    assert.deepEqual([e.pushState, e.emailState], ["none", "none"]);
    // a foldable item holds its push 30 s
    e = await evalOne((await insertOld("old:f", "assignment", { groupKey: `assign:${bob.id}:t` })).id);
    assert.ok(Math.abs(e.pushAfter!.getTime() - Date.now() - 30_000) < 5_000);

    // preferences: push off for mention, email delay 15, email never for assignment
    await db.insert(notificationPreferences).values({ userId: alice.id, categories: { mention: { push: false, email: true }, assignment: { email: false } }, emailDelayMinutes: 15 });
    e = await evalOne((await insertOld("old:m2", "mention")).id);
    assert.equal(e.pushState, "none");
    assert.ok(Math.abs(e.emailDueAt!.getTime() - Date.now() - 15 * 60_000) < 5_000);
    e = await evalOne((await insertOld("old:a2", "assignment")).id);
    assert.equal(e.emailState, "none");

    // the organisation's mail switch and a missing setup
    await db.execute(sql`insert into platform_settings (workspace_id, email_enabled) values (${A.id}, false)`);
    e = await evalOne((await insertOld("old:m3", "mention")).id);
    assert.equal(e.emailState, "none");
    await db.execute(sql`delete from platform_settings where workspace_id = ${A.id}`);

    // read, archived, can't open the page: skipped. A row older than the window is never touched.
    e = await evalOne((await insertOld("old:r", "mention", { readAt: new Date() })).id);
    assert.deepEqual([e.deliveryState, e.pushState, e.emailState], ["skipped", "none", "none"]);
    const noAccess = await db.insert(notifications).values({ workspaceId: A.id, userId: w.carol.id, pageId: P.id, kind: "mention", sourceId: "old:na" }).returning().then((r) => r[0]);
    e = await evalOne(noAccess.id);
    assert.equal(e.deliveryState, "skipped");
    const ancient = await insertOld("old:ancient", "mention", { createdAt: new Date(Date.now() - 3 * 3_600_000) });
    assert.equal(await evaluateDelivery(s, { ids: [ancient.id] }), 0);
    assert.equal((await db.select().from(notifications).where(eq(notifications.id, ancient.id)))[0].deliveryState, null);

    // a sweep with no ids settles every pending row once, and a second run settles none
    const a = await insertOld("old:sweep1", "mention");
    await evaluateDelivery(s, {});
    assert.equal((await db.select().from(notifications).where(eq(notifications.id, a.id)))[0].deliveryState, "evaluated");
    assert.equal(await evaluateDelivery(s, {}), 0);
    // other organisations' rows are scoped by their own workspace: the person list comes from the rows
    assert.equal((await db.select().from(notifications).where(and(eq(notifications.workspaceId, w.B.id)))).length, 0);
  } finally {
    await w.cleanup();
  }
});
