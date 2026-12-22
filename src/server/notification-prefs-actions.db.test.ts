/*
 * 7.7 phase 8: email alerts after a delay, the daily digest, per-person preferences, signed unsubscribe. Log mode only: nothing is sent.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/notification-prefs-actions.db.test.ts
 * Own workspace "ZZ email", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq } from "drizzle-orm";
import { follows, notificationPreferences as prefs, notifications, outbox, pages, platformSettings, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("email alerts and digest: delay, Never, read, cap, access, off switch, once a day, unsubscribe, own preferences only", { skip, timeout: 120_000 }, async () => {
  const { db } = req(`${process.cwd()}/src/server/db/index.ts`) as typeof import("./db/index");
  const send = req(`${process.cwd()}/server/email-send.ts`) as typeof import("../../server/email-send");
  const A = req(`${process.cwd()}/src/server/notification-prefs-actions.ts`) as typeof import("./notification-prefs-actions");
  const { signDigestToken } = req(`${process.cwd()}/src/lib/notify/digest.ts`) as typeof import("../lib/notify/digest");
  const sql = db.$client;
  const secret = process.env.APP_SECRET ?? "";
  const [ws] = await db.insert(workspaces).values({ name: "ZZ email", settings: { email: { mode: "log" } } as never }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "member" | "guest" = "member") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const a = await person("ZZ Ann");
    const b = await person("ZZ Ben");
    const g = await person("ZZ Guest", "guest");
    const page = (title: string, owner: string) => db.insert(pages).values({ workspaceId: ws.id, ownerId: owner, createdBy: owner, position: "a0", title }).returning().then((r) => r[0]);
    const mine = await page("ZZ <b>x</b> mine", a.id);
    const past = new Date(Date.now() - 60_000);
    let n = 0;
    const note = (userId: string, pageId: string, v: Partial<typeof notifications.$inferInsert> = {}) =>
      db.insert(notifications).values({ workspaceId: ws.id, userId, pageId, kind: "mention", category: "mention", sourceId: `zz-${tag}-${n++}`, actorId: b.id, emailState: "pending", emailDueAt: past, ...v }).returning().then((r) => r[0]);
    const state = async (id: string) => (await db.select().from(notifications).where(eq(notifications.id, id)))[0].emailState;
    const mails = (userId: string, like = "alert:") => db.select().from(outbox).where(eq(outbox.senderId, userId)).then((r) => r.filter((o) => o.itemRef?.startsWith(like)));

    // Due unread mention: one email, escaped, one-line subject, no page text.
    const n1 = await note(a.id, mine.id);
    assert.equal(await send.emailSweep(sql), 1);
    assert.equal(await state(n1.id), "sent");
    const m1 = await mails(a.id);
    assert.equal(m1.length, 1);
    assert.equal(m1[0].subject, "1 thing needs your attention");
    assert.ok(!m1[0].html.includes("<b>x</b>") && m1[0].html.includes("&lt;b&gt;x&lt;/b&gt;"));
    assert.ok(m1[0].text.includes("/inbox"));

    // Not due yet: untouched. Read: skipped. Email off for the category: skipped.
    const future = await note(a.id, mine.id, { emailDueAt: new Date(Date.now() + 3_600_000) });
    const read = await note(a.id, mine.id, { readAt: new Date() });
    const off = await note(a.id, mine.id, { kind: "comment", category: "comment" }); // email off by default for comments
    assert.equal(await send.emailSweep(sql), 0);
    assert.equal(await state(future.id), "pending");
    assert.equal(await state(read.id), "skipped");
    assert.equal(await state(off.id), "skipped");

    // Cannot open the page: skipped, no mail to Ben.
    const secretPage = await page("ZZ Ann only", a.id);
    const unreachable = await note(b.id, secretPage.id);
    assert.equal(await send.emailSweep(sql), 0);
    assert.equal(await state(unreachable.id), "skipped");
    assert.equal((await mails(b.id)).length, 0);

    // The hourly cap: 6 in the last hour, the next item waits.
    await db.insert(outbox).values(Array.from({ length: 5 }, (_, i) => ({ workspaceId: ws.id, senderId: a.id, to: a.email, subject: "x", html: "x", text: "x", status: "logged" as const, itemRef: `alert:cap${i}` })));
    const capped = await note(a.id, mine.id);
    assert.equal(await send.emailSweep(sql), 0);
    assert.equal(await state(capped.id), "pending");
    assert.equal(await send.emailSweep(sql, new Date(Date.now() + 2 * 3_600_000)), 1, "an hour later it goes");
    assert.equal(await state(capped.id), "sent");

    // Never: the choice stored as 0 skips what is still pending.
    await A.updateNotificationPreferences.call(null, {}).catch(() => {});
    me = a;
    await assert.rejects(A.updateNotificationPreferences({ emailDelayMinutes: 20 }), { code: "VALIDATION" });
    assert.equal((await A.updateNotificationPreferences({ emailDelayMinutes: null })).emailDelayMinutes, null);
    const never = await note(a.id, mine.id);
    assert.equal(await send.emailSweep(sql), 0);
    assert.equal(await state(never.id), "skipped");
    assert.equal((await A.updateNotificationPreferences({ emailDelayMinutes: 60 })).emailDelayMinutes, 60);

    // Email off for the organisation: nothing sent, items skipped.
    await db.insert(platformSettings).values({ workspaceId: ws.id, emailEnabled: false });
    const before = (await mails(a.id)).length;
    const offOrg = await note(a.id, mine.id);
    assert.equal(await send.emailSweep(sql), 0);
    assert.equal(await state(offOrg.id), "skipped");
    assert.equal((await mails(a.id)).length, before);
    assert.equal((await A.getNotificationPreferences()).emailAvailable, false);
    await db.update(platformSettings).set({ emailEnabled: true }).where(eq(platformSettings.workspaceId, ws.id));

    // Own preferences only: a patch that names someone else is refused and their row is untouched.
    await A.getNotificationPreferences();
    me = b;
    const bPrefs = await A.getNotificationPreferences();
    me = a;
    await assert.rejects(A.updateNotificationPreferences({ userId: b.id, digestEnabled: true } as never), { code: "VALIDATION" });
    const [bRow] = await db.select().from(prefs).where(eq(prefs.userId, b.id));
    assert.equal(bRow.digestEnabled, false);
    assert.equal(bPrefs.digestEnabled, false);

    // Digest: Ann follows a page Ben edited; due at her hour, sent once per local day.
    await db.update(pages).set({ lastEditedBy: b.id, lastEditedAt: new Date() }).where(eq(pages.id, mine.id));
    await db.insert(follows).values({ workspaceId: ws.id, userId: a.id, pageId: mine.id });
    await db.insert(follows).values({ workspaceId: ws.id, userId: g.id, pageId: mine.id }); // a guest with no share
    const now = new Date();
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", hourCycle: "h23", hour: "numeric" }).format(now));
    await A.updateNotificationPreferences({ digestEnabled: true, digestHour: hour, digestWeekdaysOnly: false });
    me = g;
    await A.updateNotificationPreferences({ digestEnabled: true, digestHour: hour, digestWeekdaysOnly: false });
    me = a;
    const preview = await A.previewDigest();
    assert.equal(preview.digest?.shown, 1);
    assert.equal((await db.select().from(prefs).where(eq(prefs.userId, a.id)))[0].lastDigestAt, null, "preview moves nothing");
    assert.equal(await send.digestSweep(sql, now), 1, "Ann gets one; the guest has nothing she can open");
    assert.equal(await send.digestSweep(sql, new Date(now.getTime() + 60_000)), 0, "once per local day");
    const dg = await mails(a.id, "digest:");
    assert.equal(dg.length, 1);
    assert.ok(dg[0].html.includes("edited by ZZ Ben") && dg[0].html.includes("/unsubscribe/"));
    assert.equal((await mails(g.id, "digest:")).length, 0);

    // Unsubscribe: no sign-in, works once, a replay and a forged token fail.
    const [{ digestUnsubEpoch: epoch }] = await db.select().from(prefs).where(eq(prefs.userId, a.id));
    const token = signDigestToken(a.id, epoch, secret);
    await db.update(prefs).set({ digestEnabled: true }).where(eq(prefs.userId, a.id));
    assert.deepEqual(await A.unsubscribeDigest(token), { ok: true });
    assert.equal((await db.select().from(prefs).where(eq(prefs.userId, a.id)))[0].digestEnabled, false);
    assert.deepEqual(await A.unsubscribeDigest(token), { ok: false }, "replay");
    assert.deepEqual(await A.unsubscribeDigest(signDigestToken(b.id, 0, "another-secret-another-secret-0123456789")), { ok: false }, "forged");
    assert.deepEqual(await A.unsubscribeDigest("nonsense"), { ok: false });
    assert.equal((await db.select().from(prefs).where(and(eq(prefs.userId, g.id))))[0].digestEnabled, true, "nobody else changed");
  } finally {
    await db.delete(outbox).where(eq(outbox.workspaceId, ws.id));
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    await db.delete(follows).where(eq(follows.workspaceId, ws.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(platformSettings).where(eq(platformSettings.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
