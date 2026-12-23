/*
 * Review round 6, P5: email and push claim one person at a time and save the claim before sending, so a failure between two
 * people never sends again what already went. Log mail and a fake push service: nothing leaves the machine. The "crash" is a
 * trigger that fails one person's write. Run alone: pnpm exec tsx --env-file=.env --test src/server/send-claim.db.test.ts
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createECDH, randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { load } from "./platform-test-env.test";
import { follows, notificationPreferences, notifications, outbox, pages, pushSubscriptions, workspaces } from "./db/schema";
import type { PinnedDeps } from "./net/pinned-request";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("a failure between two people: nothing already sent goes again", { skip, timeout: 90_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const E = load<typeof import("../../server/email-send")>("../../server/email-send");
  const P = load<typeof import("../../server/push-send")>("../../server/push-send");
  const { seal } = load<typeof import("./secret-box")>("secret-box");
  const w = await makeWorld("claim");
  const raw = w.db.$client;
  const mailed: string[] = [];
  const info = console.info;
  console.info = (s: unknown) => void (String(s).startsWith("[pbs mail]") && mailed.push(/to=(\S+)/.exec(String(s))![1]));
  const error = console.error;
  console.error = () => {};
  let server: http.Server | undefined;
  let own: ReturnType<typeof postgres> | undefined;
  const crash = async (on: "notifications" | "outbox" | "push_subscriptions", column: string, userId: string, when = "insert or update") => {
    await raw.unsafe(`create or replace function zz_crash() returns trigger language plpgsql as $$ begin if new.${column} = '${userId}' then raise 'ZZ crash'; end if; return new; end $$;
      create trigger zz_crash before ${when} on ${on} for each row execute function zz_crash()`);
    return () => raw.unsafe(`drop trigger zz_crash on ${on}; drop function zz_crash()`);
  };
  const add = (userId: string, v: Partial<typeof notifications.$inferInsert>, i: number) =>
    w.db.insert(notifications).values({ workspaceId: w.A.id, userId, kind: "mention", pageId: w.P.id, detail: {}, sourceId: `zz:${i}`, ...v });
  const states = async (column: "emailState" | "pushState") => Object.fromEntries((await w.db.select().from(notifications).where(eq(notifications.workspaceId, w.A.id))).map((n) => [n.userId, n[column]]));
  const attempt = (f: () => Promise<unknown>) => f().catch(() => {});
  try {
    await w.db.update(workspaces).set({ settings: { email: { mode: "log" } } }).where(eq(workspaces.id, w.A.id));

    // ---- email: Alice is older, so goes first; Bob's claim fails ----
    const due = (ago: number) => ({ emailState: "pending" as const, emailDueAt: new Date(Date.now() - ago) });
    await add(w.alice.id, due(120_000), 1);
    await add(w.bob.id, due(60_000), 2);
    let undo = await crash("notifications", "user_id", w.bob.id);
    await attempt(() => E.emailSweep(w.sql));
    await undo();
    assert.deepEqual(mailed, [w.alice.email]);
    assert.deepEqual(await states("emailState"), { [w.alice.id]: "sent", [w.bob.id]: "pending" });
    await E.emailSweep(w.sql);
    assert.deepEqual(mailed, [w.alice.email, w.bob.email], "Alice is not mailed twice");

    // The send happens, then the database fails: the claim was saved first, so no second mail.
    await w.db.delete(notifications).where(eq(notifications.workspaceId, w.A.id));
    mailed.length = 0;
    await add(w.alice.id, due(60_000), 3);
    await w.db.delete(outbox).where(eq(outbox.workspaceId, w.A.id));
    undo = await crash("outbox", "sender_id", w.alice.id, "update");
    await attempt(() => E.emailSweep(w.sql));
    await undo();
    await E.emailSweep(w.sql);
    assert.deepEqual(mailed, [w.alice.email]);
    // Z6: what was being sent stays visible, and after 10 minutes reads as failed. It is not sent again.
    const rows = () => w.db.select().from(outbox).where(eq(outbox.workspaceId, w.A.id));
    const age = () => w.db.update(outbox).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(outbox.workspaceId, w.A.id));
    const left = async () => (await rows()).map((r) => [r.to, r.status as string, /may have been sent/i.test(r.error ?? "")]);
    assert.deepEqual(await left(), [[w.alice.email, "sending", false]]);
    await E.emailSweep(w.sql);
    assert.deepEqual(await left(), [[w.alice.email, "sending", false]], "not before 10 minutes");
    await age();
    await E.emailSweep(w.sql);
    assert.deepEqual(await left(), [[w.alice.email, "failed", true]]);
    assert.deepEqual(mailed, [w.alice.email], "never resent");
    // Round 13: a send that was only slow and then went through corrects the row.
    await E.closeOutbox(w.sql, (await rows())[0]!.id, { status: "logged", error: null });
    assert.deepEqual(await left(), [[w.alice.email, "logged", false]]);
    await w.db.delete(outbox).where(eq(outbox.workspaceId, w.A.id));

    // ---- push ----
    await w.db.delete(notifications).where(eq(notifications.workspaceId, w.A.id));
    const keys = createECDH("prime256v1");
    keys.generateKeys();
    const vapid = { publicKey: keys.getPublicKey().toString("base64url"), privateKey: keys.getPrivateKey().toString("base64url"), subject: "mailto:zz@example.com" };
    for (const u of [w.alice, w.bob]) {
      const k = createECDH("prime256v1");
      k.generateKeys();
      await w.db.insert(pushSubscriptions).values({ workspaceId: w.A.id, userId: u.id, endpoint: `https://fcm.googleapis.com/fcm/send/zz-${u.id}`, p256dh: k.getPublicKey().toString("base64url"), authSealed: seal(randomBytes(16).toString("base64url")) });
    }
    // A push service on this machine that takes everything; the request path says whose device it was.
    const sent: string[] = [];
    const srv = http.createServer((q, res) => { sent.push(q.url!.split("/zz-")[1]); q.resume(); q.on("end", () => { res.writeHead(201); res.end(); }); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    server = srv;
    const port = (srv.address() as AddressInfo).port;
    const pinned: PinnedDeps = { transport: "http", resolve: async () => ["127.0.0.1"], isPublic: () => true, checkUrl: (url0) => { const url = new URL(url0); url.port = String(port); return { ok: true, url, hostname: url.hostname }; } };
    // The collab process hands the loop a plain client (the app's own one wants dates as text).
    own = postgres(process.env.DATABASE_URL!, { max: 3 });
    const push = () => P.sendDuePush(own!, { vapid, pinned });
    const dueNow = (ago: number) => ({ pushState: "pending" as const, pushAfter: new Date(Date.now() - ago) });
    await add(w.alice.id, dueNow(120_000), 4);
    await add(w.bob.id, dueNow(60_000), 5);
    undo = await crash("notifications", "user_id", w.bob.id);
    await attempt(push);
    await undo();
    assert.deepEqual(sent, [w.alice.id]);
    await push();
    assert.deepEqual(sent, [w.alice.id, w.bob.id], "Alice gets it once");

    await w.db.delete(notifications).where(eq(notifications.workspaceId, w.A.id));
    sent.length = 0;
    await w.db.delete(outbox).where(eq(outbox.workspaceId, w.A.id));
    await add(w.alice.id, dueNow(60_000), 6);
    undo = await crash("push_subscriptions", "user_id", w.alice.id);
    await attempt(push);
    await undo();
    await push();
    assert.deepEqual(sent, [w.alice.id], "claimed before the send");
    // Z6 for push: only the one that was interrupted is left in the outbox; finished ones leave nothing.
    assert.deepEqual(await left(), [[w.alice.email, "sending", false]]);
    await age();
    await push();
    assert.deepEqual(await left(), [[w.alice.email, "failed", true]]);
    assert.deepEqual(sent, [w.alice.id]);

    // ---- Z5: one person's digest failing loses neither theirs nor the next person's ----
    await w.db.delete(outbox).where(eq(outbox.workspaceId, w.A.id));
    await w.db.delete(notifications).where(eq(notifications.workspaceId, w.A.id));
    mailed.length = 0;
    const now = new Date();
    await w.db.update(workspaces).set({ settings: { email: { mode: "log" }, "workspace.timezone": "UTC" } }).where(eq(workspaces.id, w.A.id));
    await w.db.update(pages).set({ lastEditedAt: new Date(now.getTime() - 3_600_000), lastEditedBy: w.root.id }).where(eq(pages.id, w.P.id));
    for (const u of [w.alice, w.bob]) {
      await w.db.insert(follows).values({ workspaceId: w.A.id, userId: u.id, pageId: w.P.id, mode: "following" }).onConflictDoNothing();
      await w.db.insert(notificationPreferences).values({ userId: u.id, digestEnabled: true, digestHour: now.getUTCHours(), digestWeekdaysOnly: false })
        .onConflictDoUpdate({ target: notificationPreferences.userId, set: { digestEnabled: true, digestHour: now.getUTCHours(), digestWeekdaysOnly: false, lastDigestAt: null } });
    }
    undo = await crash("outbox", "sender_id", w.alice.id, "insert");
    await attempt(() => E.digestSweep(w.sql, now));
    await undo();
    assert.deepEqual(mailed, [w.bob.email], "Bob still gets theirs");
    const last = async () => Object.fromEntries((await w.db.select().from(notificationPreferences).where(inArray(notificationPreferences.userId, [w.alice.id, w.bob.id]))).map((p) => [p.userId, p.lastDigestAt !== null]));
    assert.deepEqual(await last(), { [w.alice.id]: false, [w.bob.id]: true }, "Alice's day is not used up");
    await E.digestSweep(w.sql, now);
    assert.deepEqual(mailed, [w.bob.email, w.alice.email]);
  } finally {
    console.info = info;
    console.error = error;
    server?.close();
    await own?.end();
    await raw.unsafe("drop trigger if exists zz_crash on notifications; drop trigger if exists zz_crash on outbox; drop trigger if exists zz_crash on push_subscriptions; drop function if exists zz_crash()");
    await w.db.delete(outbox).where(eq(outbox.workspaceId, w.A.id));
    await w.db.delete(notificationPreferences).where(inArray(notificationPreferences.userId, [w.alice.id, w.bob.id]));
    await w.db.delete(follows).where(eq(follows.workspaceId, w.A.id));
    await w.db.delete(pushSubscriptions).where(inArray(pushSubscriptions.userId, [w.alice.id, w.bob.id]));
    await w.cleanup();
  }
});
