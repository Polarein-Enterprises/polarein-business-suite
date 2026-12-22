/*
 * 7.7 phase 5: a client (guest) is told only about what they may read. Comment, resolve and reopen alerts come from a stored page
 * document through notifyComments; an internal thread never reaches a client, another client's words are never named, and clients
 * get no assignments, reviews or follows. Run alone: pnpm exec tsx --env-file=.env --test src/server/notify-client.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { follows, notifications, pageShares, users } from "./db/schema";
import { makeWorld } from "./notify-world.test";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

function thread(doc: Y.Doc, id: string, o: { client: boolean; comments: [string, string][]; resolved?: boolean; resolvedAt?: number; by?: string }) {
  const t = new Y.Map<unknown>();
  const list = new Y.Array<Y.Map<unknown>>();
  o.comments.forEach(([cid, userId], i) => {
    const c = new Y.Map<unknown>();
    c.set("id", cid); c.set("userId", userId); c.set("createdAt", Date.now() - 1000 + i); c.set("body", []);
    list.push([c]);
  });
  t.set("id", id); t.set("comments", list); t.set("resolved", o.resolved ?? false); t.set("metadata", o.client ? { client: true } : {});
  if (o.resolvedAt) { t.set("resolvedUpdatedAt", o.resolvedAt); t.set("resolvedBy", o.by); }
  doc.getMap("threads").set(id, t);
}

test("notify client: guests only get alerts for threads they can read", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld("notify-client");
  const { db, sql: s, A, root, alice, bob, guest, P } = w;
  const { notify } = await import("./notify");
  const { notifyComments } = await import("../../server/notify-comments");
  try {
    const gus = await db.insert(users).values({ workspaceId: A.id, email: `gus-${w.tag}@example.com`, name: "Gus", role: "guest" }).returning().then((r) => r[0]);
    for (const g of [guest, gus]) await db.insert(pageShares).values({ pageId: P.id, userId: g.id, level: "comment", createdBy: root.id, clientActions: ["comment"] });
    await db.insert(follows).values({ workspaceId: A.id, userId: bob.id, pageId: P.id, mode: "following", reason: "manual", createdAt: new Date(Date.now() - 3_600_000) });
    const told = (userId: string) => w.unread(userId).then((r) => r.filter((n) => n.kind === "comment"));

    const doc = new Y.Doc();
    // an internal thread: alice started it, bob replied. Nothing of it may reach a client.
    thread(doc, "internal", { client: false, comments: [["i1", alice.id], ["i2", bob.id]] });
    // a client thread started by Gina with a reply from alice
    thread(doc, "gina", { client: true, comments: [["g1", guest.id], ["g2", alice.id]] });
    // a thread a member opened for clients; Gina and Gus both replied
    thread(doc, "shared", { client: true, comments: [["s1", alice.id], ["s2", guest.id], ["s3", gus.id]] });
    assert.ok((await notifyComments(s, P.id, doc)) > 0);

    const gina = await told(guest.id);
    assert.deepEqual(gina.map((n) => n.params.comment_id), ["g2"], "Gina is told of alice's reply in her own thread only; Gus's reply is another client's words");
    assert.ok(gina.every((n) => n.params.thread_id !== "internal"), "an internal thread never reaches a client");
    const gusItems = await told(gus.id);
    assert.deepEqual(gusItems.map((n) => n.params.comment_id), [], "Gus replied to nothing alice wrote after him, and Gina's words are not his");
    // members: alice (starter and in the thread) hears the replies; bob follows and hears the rest; nobody hears their own
    const aliceItems = (await told(alice.id)).map((n) => n.params.comment_id);
    assert.ok(aliceItems.includes("i2") && aliceItems.includes("s2") && aliceItems.includes("s3"));
    assert.ok(!aliceItems.includes("i1") && !aliceItems.includes("g2") && !aliceItems.includes("g1"), "not her own comments, and she was not in Gina's thread before g1");
    assert.ok((await told(bob.id)).every((n) => n.params.comment_id !== "i2"));
    assert.ok((await told(bob.id)).some((n) => n.params.comment_id === "g1"), "a follower hears client threads too");
    // storing again alerts nobody a second time
    assert.equal(await notifyComments(s, P.id, doc), 0);
    // push and email are only ever planned for what was written
    assert.equal((await db.select().from(notifications).where(eq(notifications.userId, guest.id))).filter((n) => n.params.thread_id === "internal").length, 0);

    // resolve and reopen tell the starter, a client only for a thread in their copy
    const doc2 = new Y.Doc();
    thread(doc2, "gina2", { client: true, comments: [["r1", guest.id]], resolved: true, resolvedAt: Date.now() - 500, by: alice.id });
    thread(doc2, "int2", { client: false, comments: [["r2", alice.id]], resolved: true, resolvedAt: Date.now() - 400, by: bob.id });
    thread(doc2, "reopened", { client: true, comments: [["r3", guest.id]], resolved: false, resolvedAt: Date.now() - 300 });
    await notifyComments(s, P.id, doc2);
    const kinds = (await w.unread(guest.id)).map((n) => n.params.event);
    assert.ok(kinds.includes("comment.resolved") && kinds.includes("comment.reopened"));
    assert.equal((await w.unread(alice.id)).filter((n) => n.params.event === "comment.resolved" && n.params.thread_id === "int2").length, 1);
    // old events are history: a comment written an hour ago alerts nobody
    const doc3 = new Y.Doc();
    thread(doc3, "old", { client: true, comments: [["o1", alice.id]] });
    (doc3.getMap("threads").get("old") as Y.Map<unknown>).get("comments");
    const oldC = ((doc3.getMap("threads").get("old") as Y.Map<unknown>).get("comments") as Y.Array<Y.Map<unknown>>).get(0);
    oldC.set("createdAt", Date.now() - 3_600_000);
    assert.equal(await notifyComments(s, P.id, doc3), 0);

    // notify itself: a client gets nothing but mentions and replies in their own thread, and never follows
    const base = { workspaceId: A.id, userId: guest.id, actorId: alice.id, pageId: P.id };
    assert.deepEqual(await notify(s, { ...base, event: "comment.created", sourceId: "c:x" }), { ok: false, skipped: "client_not_allowed" });
    assert.ok((await notify(s, { ...base, event: "comment.created", sourceId: "c:y", inOwnClientThread: true })).ok);
    assert.deepEqual(await notify(s, { ...base, event: "row.person_added", sourceId: "c:z", aimed: true }), { ok: false, skipped: "client_not_allowed" });
    assert.deepEqual(await notify(s, { ...base, event: "review.requested", sourceId: "c:r", aimed: true }), { ok: false, skipped: "client_not_allowed" });
    assert.ok((await notify(s, { ...base, event: "mention.created", sourceId: "c:m" })).ok, "a mention on an exactly shared page");
    const other = await w.page({ title: "ZZ Not shared", position: "a9" });
    assert.deepEqual(await notify(s, { ...base, pageId: other.id, event: "mention.created", sourceId: "c:n" }), { ok: false, skipped: "no_access" });
    assert.equal((await db.select().from(follows).where(eq(follows.userId, guest.id))).length, 0);
  } finally {
    await w.cleanup();
  }
});
