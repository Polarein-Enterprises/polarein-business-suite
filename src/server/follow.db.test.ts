/*
 * 7.7 phase 5: follow, mute, the Following list and review requests. Run alone:
 * pnpm exec tsx --env-file=.env --test src/server/follow.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { follows, notifications, pageShares, users } from "./db/schema";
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

const code = (fn: () => Promise<unknown>, c: string, re?: RegExp) =>
  assert.rejects(fn, (e: unknown) => (e as { code?: string }).code === c && (!re || re.test((e as Error).message)));

test("follow: set, state, list, review request and answer", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld("follow");
  const { db, sql: s, A, root, alice, bob, carol, guest, P } = w;
  const F = req(`${process.cwd()}/src/server/follow-actions.ts`) as typeof import("./follow-actions");
  const { autoFollow } = await import("./notify");
  try {
    // ---- following ----
    me = alice;
    assert.deepEqual(await F.getFollowState(P.id), { mode: null, reason: null, canFollow: true });
    assert.deepEqual(await F.setFollow(P.id, "muted"), { mode: "muted" });
    assert.equal((await F.getFollowState(P.id)).mode, "muted");
    await autoFollow(s, { workspaceId: A.id, userId: alice.id, pageId: P.id, reason: "commenter" });
    assert.equal((await F.getFollowState(P.id)).mode, "muted", "automatic following never undoes a chosen mode");
    await F.setFollow(P.id, "not_following");
    await autoFollow(s, { workspaceId: A.id, userId: alice.id, pageId: P.id, reason: "assigned" });
    assert.equal((await F.getFollowState(P.id)).mode, "not_following");
    await code(() => F.setFollow(P.id, "loud" as never), "VALIDATION");
    me = carol;
    await code(() => F.setFollow(P.id, "following"), "NOT_FOUND");
    await code(() => F.getFollowState(P.id), "NOT_FOUND");
    me = guest; // a client, even with a share
    await db.insert(pageShares).values({ pageId: P.id, userId: guest.id, level: "comment", createdBy: root.id });
    await code(() => F.setFollow(P.id, "following"), "FORBIDDEN");
    assert.equal((await F.getFollowState(P.id)).canFollow, false);
    assert.deepEqual((await F.listFollows()).items, []);
    await autoFollow(s, { workspaceId: A.id, userId: guest.id, pageId: P.id, reason: "creator" });
    assert.equal((await db.select().from(follows).where(eq(follows.userId, guest.id))).length, 0, "clients never follow");

    // ---- the Following list ----
    me = alice;
    const pages5 = [];
    for (let i = 0; i < 5; i++) pages5.push(await w.page({ title: `ZZ Followed ${i}`, position: `b${i}` }));
    for (const [i, p] of pages5.entries()) {
      await F.setFollow(p.id, i === 4 ? "muted" : "following");
      await db.update(follows).set({ updatedAt: new Date(Date.now() - (5 - i) * 60_000) }).where(and(eq(follows.userId, alice.id), eq(follows.pageId, p.id)));
    }
    const first = await F.listFollows({ limit: 2 });
    assert.deepEqual(first.items.map((x) => x.title), ["ZZ Followed 4", "ZZ Followed 3"]);
    assert.equal(first.items[0].mode, "muted");
    assert.ok(first.nextCursor);
    const second = await F.listFollows({ limit: 2, cursor: first.nextCursor });
    assert.deepEqual(second.items.map((x) => x.title), ["ZZ Followed 2", "ZZ Followed 1"]);
    const third = await F.listFollows({ limit: 2, cursor: second.nextCursor });
    assert.deepEqual(third.items.map((x) => x.title), ["ZZ Followed 0"]);
    assert.equal(third.nextCursor, null);
    assert.deepEqual((await F.listFollows({ q: "followed 2" })).items.map((x) => x.title), ["ZZ Followed 2"]);
    assert.ok(!(await F.listFollows({ limit: 50 })).items.some((x) => x.pageId === P.id), "Not following is not listed");
    // a follower who loses access keeps the row but the list leaves it out; it returns with access
    const hidden = await w.page({ title: "ZZ Hidden", position: "c0", teamspaceId: null, ownerId: alice.id });
    await F.setFollow(hidden.id, "following");
    assert.ok((await F.listFollows({ limit: 50 })).items.some((x) => x.pageId === hidden.id));
    await db.update((await import("./db/schema")).pages).set({ ownerId: root.id }).where(eq((await import("./db/schema")).pages.id, hidden.id));
    assert.ok(!(await F.listFollows({ limit: 50 })).items.some((x) => x.pageId === hidden.id));
    assert.equal((await db.select().from(follows).where(eq(follows.pageId, hidden.id))).length, 1);

    // ---- reviews ----
    me = alice;
    await code(() => F.requestReview(P.id, []), "VALIDATION");
    await code(() => F.requestReview(P.id, [alice.id]), "VALIDATION");
    await code(() => F.requestReview(P.id, [carol.id]), "VALIDATION", /Carol can't open this page\. Share it first/);
    await code(() => F.requestReview(P.id, [guest.id]), "VALIDATION");
    await code(() => F.requestReview(P.id, [w.stranger.id]), "VALIDATION");
    const crowd: string[] = [];
    for (let i = 0; i < 11; i++) crowd.push((await db.insert(users).values({ workspaceId: A.id, email: `zz-r${i}-${w.tag}@example.com`, name: `R${i}` }).returning())[0].id);
    await code(() => F.requestReview(P.id, crowd), "VALIDATION", /up to 10/);
    assert.equal((await db.select().from(notifications).where(eq(notifications.kind, "review"))).length, 0, "a refused request makes no item");
    const res = await F.requestReview(P.id, [bob.id, bob.id]);
    assert.deepEqual(res.requested, [{ userId: bob.id, name: "Bob" }]);
    let item = (await w.unread(bob.id)).find((n) => n.kind === "review")!;
    assert.equal(item.reviewState, "open");
    assert.equal(item.category, "review");
    assert.equal(item.isDirected, true);
    assert.equal(item.actorId, alice.id);
    assert.equal((await db.select().from(follows).where(and(eq(follows.userId, bob.id), eq(follows.pageId, P.id))))[0].reason, "assigned", "reviewers follow the page");
    // a repeat refreshes the same item and makes it unread
    await db.update(notifications).set({ readAt: new Date(), archivedAt: new Date() }).where(eq(notifications.id, item.id));
    await F.requestReview(P.id, [bob.id]);
    const again = (await w.unread(bob.id)).filter((n) => n.kind === "review");
    assert.equal(again.length, 1);
    assert.equal(again[0].id, item.id);
    assert.equal(again[0].readAt, null);
    assert.equal(again[0].archivedAt, null);

    // answering: only the item's owner, once
    me = alice;
    await code(() => F.completeReview(item.id, "approved"), "NOT_FOUND");
    me = carol;
    await code(() => F.completeReview(item.id, "approved"), "NOT_FOUND");
    me = bob;
    await code(() => F.completeReview(item.id, "maybe" as never), "VALIDATION");
    assert.deepEqual(await F.completeReview(item.id, "changes_requested"), { reviewState: "changes_requested" });
    item = (await db.select().from(notifications).where(eq(notifications.id, item.id)))[0];
    assert.equal(item.reviewState, "changes_requested");
    assert.ok(item.readAt);
    await code(() => F.completeReview(item.id, "approved"), "NOT_FOUND");
    const back = (await w.unread(alice.id)).filter((n) => n.kind === "review");
    assert.equal(back.length, 1);
    assert.equal(back[0].params.event, "review.completed");
    assert.equal(back[0].params.outcome, "changes_requested");
    assert.equal(back[0].actorId, bob.id);
    // the answer's push is planned like any item (the requester is told, aimed at them)
    assert.equal(back[0].isDirected, true);
    // another request after an answer opens a fresh cycle
    me = alice;
    await F.requestReview(P.id, [bob.id]);
    assert.equal((await db.select().from(notifications).where(eq(notifications.id, item.id)))[0].reviewState, "open");
    // at most 20 requests an hour per person
    let stopped = 0;
    for (let i = 0; i < 25 && !stopped; i++) await F.requestReview(P.id, [bob.id]).catch((e) => { if ((e as { code?: string }).code === "LIMIT") stopped = i + 1; else throw e; });
    assert.ok(stopped > 0 && stopped <= 20, `the review limit stopped request ${stopped}`);
    me = bob;
    await F.requestReview(P.id, [alice.id]); // another person's allowance is their own
  } finally {
    await w.cleanup();
  }
});
