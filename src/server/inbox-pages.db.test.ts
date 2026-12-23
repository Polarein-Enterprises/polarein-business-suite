/*
 * 7.7 SN-5 audit gaps (F11). Run alone.
 * 7.7 phase 6: the Inbox actions, the unread count and the live-stream fan-out. Run alone:
 * pnpm exec tsx --env-file=.env --test src/server/inbox.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { notifications, pages, users } from "./db/schema";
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

test("inbox pages: folded targets, order, 30 a page, mark all per tab, trashed pages", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld("inboxpages");
  const { db, sql: s, A, alice, bob, carol, P } = w;
  const { notify } = await import("./notify");
  const I = req(`${process.cwd()}/src/server/inbox-actions.ts`) as typeof import("./inbox-actions");
  try {
    const r1 = await w.page({ title: "ZZ row one", position: "c0" });
    const r2 = await w.page({ title: "ZZ row two", position: "c1" });
    const hidden = await w.page({ title: "ZZ row hidden", position: "c2", accessRestricted: true });
    const t0 = Date.now() - 3_600_000;
    const assign = (row: string, at: number) => notify(s, { workspaceId: A.id, userId: bob.id, event: "row.person_added", actorId: alice.id, pageId: P.id, sourceId: `a:${row}`, targetId: row, groupKey: `assign:${alice.id}:t`, aimed: true, now: new Date(t0 + at) });
    await assign(r1.id, 0);
    // 34 plain items made after the first assignment, then two more targets fold into it.
    await db.insert(notifications).values(Array.from({ length: 34 }, (_, i) => ({ workspaceId: A.id, userId: bob.id, actorId: alice.id, pageId: P.id, kind: (i < 3 ? "mention" : "sent_to_you") as "mention", sourceId: `n:${i}`, createdAt: new Date(t0 + 1000 + i), updatedAt: new Date(t0 + 1000 + i) })));
    await assign(r2.id, 30_000);
    await assign(hidden.id, 40_000);

    me = bob;
    const first = await I.listInbox();
    assert.equal(first.items.length, 30);
    assert.equal(first.items[0].groupCount, 3, "a fold that was updated rises to the top");
    assert.equal(first.items[0].expandable, true);
    const second = await I.listInbox({ cursor: first.nextCursor });
    assert.equal(second.items.length, 5);
    assert.equal(second.nextCursor, null);
    assert.equal(new Set([...first.items, ...second.items].map((i) => i.id)).size, 35);
    assert.deepEqual([first.total, first.unread], [35, 35]);

    const fold = first.items[0].id;
    assert.deepEqual((await I.expandInboxItem(fold)).map((t) => t.title), ["ZZ row one", "ZZ row two"], "the target bob can't open is left out");
    me = carol;
    assert.deepEqual(await I.expandInboxItem(fold), [], "someone else's item expands to nothing");
    me = bob;

    // Mark all read is the tab's own items only.
    assert.equal((await I.listInbox({ tab: "mentions" })).tabUnread, 3);
    await I.markNotificationsRead(null, { all: true, category: "mentions" });
    assert.deepEqual([(await I.listInbox({ tab: "mentions" })).tabUnread, (await I.listInbox()).unread], [0, 32]);

    // A trashed page's items stay, marked.
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, P.id));
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, r1.id));
    const after = await I.listInbox();
    assert.equal(after.total, 35);
    assert.ok(after.items.every((i) => i.trashed));
    assert.equal((await I.expandInboxItem(fold))[0].trashed, true);

    // Past a hundred the counts stop ("99+"), found behind hundreds of items bob can't open; he still never sees those.
    const many = (n: number, pageId: string, tag: string, at: number) =>
      db.insert(notifications).values(Array.from({ length: n }, (_, i) => ({ workspaceId: A.id, userId: bob.id, actorId: alice.id, pageId, kind: "mention" as const, sourceId: `${tag}:${i}`, createdAt: new Date(t0 + at + i), updatedAt: new Date(t0 + at + i) })));
    await many(130, P.id, "old", 100_000);
    await many(1100, hidden.id, "hidden", 200_000);
    assert.equal(await I.getUnreadCount(), 100);
    const big = await I.listInbox();
    assert.deepEqual([big.total, big.unread, big.items.length], [100, 100, 30]);
    assert.ok(big.items.every((i) => i.pageId !== hidden.id));
  } finally {
    await w.cleanup();
  }
});
