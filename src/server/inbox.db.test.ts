/*
 * 7.7 phase 6: the Inbox actions, the unread count and the live-stream fan-out. Run alone:
 * pnpm exec tsx --env-file=.env --test src/server/inbox.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { notifications, pageShares, users } from "./db/schema";
import { makeWorld } from "./notify-world.test";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("the fan-out: only that person's subscribers hear it, unsubscribe works, the frame holds the count only", async () => {
  const { createFanout, frame } = await import("./notify/stream");
  const f = createFanout();
  const heard: string[] = [];
  const offA = f.subscribe("a", () => heard.push("a1"));
  f.subscribe("a", () => heard.push("a2"));
  f.subscribe("b", () => heard.push("b"));
  f.emit("a");
  f.emit("nobody");
  assert.deepEqual(heard, ["a1", "a2"]);
  offA();
  f.emit("a");
  assert.deepEqual(heard, ["a1", "a2", "a2"]);
  assert.equal(f.size(), 2);
  assert.equal(frame(3), 'id: 3\ndata: {"unread":3}\n\n');
});

test("inbox: listInbox keeps the old rows, counts, read, unread, archive, review, own rows only, clients", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld("inbox");
  const { db, sql: s, A, root, alice, bob, carol, guest, P } = w;
  const { notify } = await import("./notify");
  const I = req(`${process.cwd()}/src/server/inbox-actions.ts`) as typeof import("./inbox-actions");
  const E = req(`${process.cwd()}/src/server/editor-actions.ts`) as typeof import("./editor-actions");
  const S = await import("./notify/stream");
  try {
    // bob: 3 folded assignments, a review request, a mention, and an old-style row (no category, no params)
    for (let n = 1; n <= 3; n++) await notify(s, { workspaceId: A.id, userId: bob.id, event: "row.person_added", actorId: alice.id, pageId: P.id, sourceId: `a:${n}`, targetId: `00000000-0000-4000-8000-00000000000${n}`, groupKey: `assign:${alice.id}:tbl`, aimed: true });
    await notify(s, { workspaceId: A.id, userId: bob.id, event: "review.requested", actorId: alice.id, pageId: P.id, sourceId: `review:${P.id}:${bob.id}`, aimed: true, reviewState: "open" });
    await notify(s, { workspaceId: A.id, userId: bob.id, event: "mention.created", actorId: alice.id, pageId: P.id, sourceId: "m:1", aimed: true });
    await db.insert(notifications).values({ workspaceId: A.id, userId: bob.id, actorId: alice.id, pageId: P.id, kind: "sent_to_you", sourceId: "old:1", detail: { message: "hi" } });

    me = bob;
    const inbox = await I.listInbox();
    const old = await E.listNotifications();
    assert.equal(inbox.length, old.length);
    for (const r of old) {
      const x = inbox.find((i) => i.id === r.id)!;
      assert.deepEqual(Object.fromEntries(Object.keys(r).map((k) => [k, (x as Record<string, unknown>)[k]])), r, "every old field is unchanged");
    }
    const by = (c: string) => inbox.filter((i) => i.category === c);
    assert.equal(by("assignment").length, 1, "three assignments fold into one row");
    assert.equal(by("assignment")[0].groupCount, 3);
    assert.equal(by("assignment")[0].params.event, "row.person_added");
    assert.equal(by("review")[0].reviewState, "open");
    assert.equal(by("mention").length, 1);
    const legacy = inbox.find((i) => i.kind === "sent_to_you")!;
    assert.deepEqual([legacy.category, legacy.groupCount, legacy.reviewState, legacy.params], ["update", 1, null, {}]);
    assert.equal(await I.getUnreadCount(), 4);

    // own rows only: carol cannot read, archive or unread bob's rows (ids are ignored without an error)
    const ids = inbox.map((i) => i.id);
    me = carol;
    await I.markNotificationsRead(ids);
    await I.archiveNotifications(ids);
    assert.equal((await db.select().from(notifications).where(eq(notifications.userId, bob.id))).filter((r) => r.readAt || r.archivedAt).length, 0);
    assert.equal(await I.getUnreadCount(), 0);
    assert.deepEqual(await I.listInbox(), []);

    // read, unread, archive
    me = bob;
    await I.markNotificationsRead([legacy.id]);
    assert.equal(await I.getUnreadCount(), 3);
    await I.markNotificationUnread([legacy.id]);
    assert.equal(await I.getUnreadCount(), 4);
    await I.archiveNotifications([legacy.id]);
    const a = (await db.select().from(notifications).where(eq(notifications.id, legacy.id)))[0];
    assert.ok(a.archivedAt && a.readAt, "archiving also reads");
    assert.equal(await I.getUnreadCount(), 3);
    await I.archiveNotifications([legacy.id], false);
    assert.equal((await I.listInbox()).find((i) => i.id === legacy.id)!.archivedAt, null);
    await I.markNotificationsRead(null);
    assert.equal(await I.getUnreadCount(), 0);

    // review: only bob answers, once; alice then has the answer
    const review = by("review")[0];
    me = alice;
    await assert.rejects(() => I.completeReview(review.id, "approved"), (e: unknown) => (e as { code?: string }).code === "NOT_FOUND");
    me = bob;
    assert.deepEqual(await I.completeReview(review.id, "approved"), { reviewState: "approved" });
    assert.equal((await I.listInbox()).find((i) => i.id === review.id)!.reviewState, "approved");
    await assert.rejects(() => I.completeReview(review.id, "approved"), (e: unknown) => (e as { code?: string }).code === "NOT_FOUND");
    me = alice;
    const back = (await I.listInbox()).find((i) => i.category === "review")!;
    assert.equal(back.params.event, "review.completed");
    assert.equal(back.params.outcome, "approved");
    assert.equal(back.reviewState, null);

    // a client sees and counts only the rows whose page they can still open
    const Q = await w.page({ title: "ZZ Shared", position: "b0" });
    await db.insert(pageShares).values({ pageId: Q.id, userId: guest.id, level: "comment", createdBy: root.id });
    await db.insert(notifications).values([
      { workspaceId: A.id, userId: guest.id, actorId: alice.id, pageId: Q.id, kind: "mention", sourceId: "g:1" },
      { workspaceId: A.id, userId: guest.id, actorId: alice.id, pageId: P.id, kind: "mention", sourceId: "g:2" },
    ]);
    me = guest;
    assert.deepEqual((await I.listInbox()).map((i) => i.pageId), [Q.id]);
    assert.equal(await I.getUnreadCount(), 1);

    // the live channel: a change of my rows reaches my subscriber, and only mine
    const hits: string[] = [];
    const offBob = await S.onUnreadChange(bob.id, () => hits.push("bob"));
    const offCarol = await S.onUnreadChange(carol.id, () => hits.push("carol"));
    await notify(s, { workspaceId: A.id, userId: bob.id, event: "mention.created", actorId: alice.id, pageId: P.id, sourceId: "m:live", aimed: true });
    for (let t = 0; t < 40 && !hits.length; t++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(hits, ["bob"]);
    offBob();
    offCarol();
  } finally {
    await (await import("./notify/stream")).closeHub();
    await w.cleanup();
  }
});
