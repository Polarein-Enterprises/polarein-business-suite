/*
 * A meeting attendee has no share on the meeting's page, and must still get its alerts: in the Inbox, by email and by push.
 * Someone who does not attend gets nothing. Against Postgres (skipped without DATABASE_URL; run alone). Mail is log mode and
 * push goes to a local fake, so nothing leaves the machine.
 */
import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import postgres from "postgres";
import { load, me } from "./platform-test-env.test";
import { meetingAttendees, meetings, notificationPreferences, notifications, outbox, pushSubscriptions, workspaces } from "./db/schema";
import { purgeAuditLog } from "./test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("meeting alerts reach attendees and nobody else", { skip, timeout: 90_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const { notify } = load<typeof import("./notify")>("notify");
  const { emailSweep } = load<typeof import("../../server/email-send")>("../../server/email-send");
  const { sendDuePush } = load<typeof import("../../server/push-send")>("../../server/push-send");
  const { listInbox } = load<typeof import("./inbox-actions")>("inbox-actions");
  const { seal } = load<typeof import("./secret-box")>("secret-box");
  const w = await makeWorld("attend");
  const own = postgres(process.env.DATABASE_URL!, { max: 2 }); // the collab process has its own client
  const hits: string[] = [];
  const server = createServer((q, s) => (hits.push(q.url!), s.writeHead(201).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    await w.db.update(workspaces).set({ settings: { email: { mode: "log" } } }).where(eq(workspaces.id, w.A.id));
    const m = await w.page({ kind: "meeting", title: "ZZ standup", teamspaceId: null, ownerId: w.root.id });
    await w.db.insert(meetings).values({ id: m.id, workspaceId: w.A.id, mode: "in_person", language: "en", ownerUserId: w.root.id, heldAt: new Date() });
    await w.db.insert(meetingAttendees).values({ meetingId: m.id, userId: w.bob.id, displayName: "Bob", addedBy: w.root.id });
    for (const u of [w.bob, w.carol]) {
      await w.db.insert(notificationPreferences).values({ userId: u.id, workspaceId: w.A.id, categories: { meeting: { push: true, email: true } } } as never); // off by default
      const key = createECDH("prime256v1");
      await w.db.insert(pushSubscriptions).values({ workspaceId: w.A.id, userId: u.id, endpoint: `https://fcm.googleapis.com/fcm/send/${w.tag}-${u.name}`, p256dh: key.generateKeys().toString("base64url"), authSealed: seal(Buffer.from("0123456789abcdef").toString("base64url")) });
    }
    const tell = (userId: string) => notify(w.sql, { workspaceId: w.A.id, userId, event: "meeting.added", actorId: w.root.id, pageId: m.id, sourceId: `meet:${userId}` });
    assert.equal((await tell(w.bob.id)).ok, true, "an attendee is told");
    assert.deepEqual(await tell(w.carol.id), { ok: false, skipped: "no_access" });

    // Rows that got in another way (or an attendee taken off since) are still checked when they are shown and sent.
    await w.db.insert(notifications).values({ workspaceId: w.A.id, userId: w.carol.id, pageId: m.id, kind: "meeting", sourceId: "old:carol" });
    await w.db.execute(sql`update notifications set email_state = 'pending', email_due_at = now() - interval '1 minute', push_state = 'pending', push_after = now() - interval '1 minute' where workspace_id = ${w.A.id}`);
    await emailSweep(own, new Date());
    const ec = createECDH("prime256v1");
    ec.generateKeys();
    await sendDuePush(own, {
      vapid: { publicKey: ec.getPublicKey().toString("base64url"), privateKey: ec.getPrivateKey().toString("base64url"), subject: "mailto:a@example.com" },
      pinned: { transport: "http", resolve: async () => ["127.0.0.1"], isPublic: () => true, checkUrl: (raw) => { const url = new URL(raw); url.port = String(port); return { ok: true, url, hostname: url.hostname }; } },
    });
    const state = async (userId: string) => (await w.db.select().from(notifications).where(eq(notifications.userId, userId))).map((n) => [n.emailState, n.pushState])[0];
    assert.deepEqual(await state(w.bob.id), ["sent", "sent"]);
    assert.deepEqual(await state(w.carol.id), ["skipped", "skipped"]);
    assert.equal(hits.length, 1);
    assert.equal((await w.db.select().from(outbox).where(eq(outbox.workspaceId, w.A.id))).length, 1);

    me.user = w.bob;
    assert.equal((await listInbox()).items.length, 1);
    me.user = w.carol;
    assert.equal((await listInbox()).items.length, 0);
  } finally {
    server.close();
    await own.end();
    for (const t of [outbox, pushSubscriptions, notifications]) await w.db.delete(t).where(eq(t.workspaceId, w.A.id));
    await w.db.delete(meetingAttendees).where(eq(meetingAttendees.addedBy, w.root.id));
    await w.db.delete(meetings).where(eq(meetings.workspaceId, w.A.id));
    await w.db.delete(notificationPreferences).where(inArray(notificationPreferences.userId, [w.bob.id, w.carol.id]));
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});
