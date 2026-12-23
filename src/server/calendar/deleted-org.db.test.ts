/*
 * D-2 (R36 S-1's kind): the calendar loops leave an organisation alone while it is being deleted, and cancelling the
 * deletion pushes what changed meanwhile. Google is a fake that only counts.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("calendar polling, the weekly roll, push pick-up and the nightly check skip a deleted organisation", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const s = schema;
  const { pollCalendars, rollSyncWindow, handleGoogleNotification, watchToken, renewCalendarWatches, syncNewConnections, syncAllCalendarLists } = await import("./sync");
  const { pickUpChanges, drainPushQueue } = await import("./push");
  const { createPushLoop } = await import("../../../server/calendar-push");
  const { setOrgDeleted } = await import("../org-lifecycle");
  const tag = `zz-d2-${Date.now()}`;
  const calls: string[] = [];
  const fetch = (async (url: string | URL) => (calls.push(String(url)), new Response(JSON.stringify({ items: [] }), { status: 200 }))) as typeof globalThis.fetch;
  const token = async () => ({ ok: true as const, token: "t" });
  const [ws] = await db.insert(s.workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const [u] = await db.insert(s.users).values({ workspaceId: ws.id, email: `${tag}@example.com`, name: "ZZ", role: "owner" }).returning();
    const [conn] = await db.insert(s.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: [] }).returning();
    await db.insert(s.googleCalendars).values({ workspaceId: ws.id, userId: u.id, connectionId: conn.id, googleId: tag, name: "ZZ", accessRole: "owner", isShown: true });
    const [cal] = await db.insert(s.calendarPushCalendars).values({ workspaceId: ws.id, name: "ZZ", googleId: `p-${tag}`, ownerConnectionId: conn.id, createdBy: u.id }).returning();
    const [table] = await db.insert(s.pages).values({ workspaceId: ws.id, ownerId: u.id, createdBy: u.id, title: "ZZ", kind: "database", position: "a0" }).returning();
    const [due] = await db.insert(s.databaseProps).values({ databasePageId: table.id, name: "Due", type: "date", position: "a0" }).returning();
    const [src] = await db.insert(s.calendarSources).values({ workspaceId: ws.id, tableId: table.id, dateFieldId: due.id, name: "ZZ", createdBy: u.id, updatedBy: u.id, pushEnabled: true, pushCalendarId: cal.id, pushStatus: "active" }).returning();
    const [row] = await db.insert(s.pages).values({ workspaceId: ws.id, ownerId: u.id, createdBy: u.id, parentId: table.id, title: "ZZ row", position: "a1", props: { [due.id]: "2030-01-05" } }).returning();

    const clock = () => new Date(Date.now() + 60_000);
    const sync = { workspaceId: ws.id, fetch, token, sleep: async () => {} };
    const push = { workspaceId: ws.id, now: clock, pace: async () => {}, origin: "https://pbs.example.com", google: { fetch, token, sleep: async () => {} } };
    const me = { id: u.id, workspaceId: ws.id } as Parameters<typeof setOrgDeleted>[0];
    await setOrgDeleted(me, true, db);

    // A Google notification, the watch renewals and the calendar lists (someone just connected, and the daily pass).
    const [newcomer] = await db.insert(s.users).values({ workspaceId: ws.id, email: `n-${tag}@example.com`, name: "ZZ new", role: "member" }).returning();
    await db.insert(s.userConnections).values({ workspaceId: ws.id, userId: newcomer.id, provider: "google", accountEmail: newcomer.email, scopes: [] });
    const channel = "22222222-2222-4222-8222-222222222222";
    await db.update(s.googleCalendars).set({ watchChannelId: channel, watchResourceId: "r", watchExpiresAt: new Date() }).where(eq(s.googleCalendars.workspaceId, ws.id));
    const ran: string[] = [];
    assert.equal(await handleGoogleNotification({ workspaceId: ws.id, channelId: channel, resourceState: "exists", token: watchToken(ws.id, channel) }, (id) => ran.push(id)), 200);
    assert.equal(ran.length, 0, "notification");
    await renewCalendarWatches(sync, { CALENDAR_WEBHOOK_URL: "https://pbs.example.com/api/google/calendar/notify" });
    await syncNewConnections(sync);
    await syncAllCalendarLists(sync);
    assert.deepEqual(calls, [], "watches and lists");

    assert.equal(await pollCalendars(sync), 0, "poll");
    assert.equal(await rollSyncWindow(sync, 0), 0, "weekly roll");
    assert.equal((await pickUpChanges(new Date(0), push)).queued, 0, "pick-up");
    await db.insert(s.calendarPushItems).values({ sourceId: src.id, rowId: row.id, pushCalendarId: cal.id, googleEventId: "zz" });
    assert.equal((await drainPushQueue({}, push)).handled, 0, "what was queued before");
    await createPushLoop(push).tick();
    const [c] = await db.select().from(s.calendarPushCalendars).where(eq(s.calendarPushCalendars.id, cal.id));
    assert.equal(c.lastReconciledAt, null, "nightly check");
    assert.deepEqual(calls, [], "Google hears nothing");
    await db.delete(s.calendarPushItems).where(eq(s.calendarPushItems.sourceId, src.id));

    await setOrgDeleted(me, false, db);
    const [back] = await db.select().from(s.calendarSources).where(eq(s.calendarSources.id, src.id));
    assert.equal(back.pushStatus, "backfilling", "cancelling queues a backfill");
    await pickUpChanges(clock(), push); // nothing new since now: only the backfill can queue the row
    assert.equal((await db.select().from(s.calendarPushItems).where(eq(s.calendarPushItems.sourceId, src.id))).length, 1);
    assert.equal(await rollSyncWindow(sync, 0), 1);
    assert.equal(await handleGoogleNotification({ workspaceId: ws.id, channelId: channel, resourceState: "exists", token: watchToken(ws.id, channel) }, (id) => ran.push(id)), 200);
    assert.equal(ran.length, 1, "heard again once cancelled");
  } finally {
    await db.delete(s.notifications).where(eq(s.notifications.workspaceId, ws.id));
    await db.delete(s.calendarSources).where(eq(s.calendarSources.workspaceId, ws.id));
    await db.delete(s.calendarPushCalendars).where(eq(s.calendarPushCalendars.workspaceId, ws.id));
    await db.delete(s.googleCalendars).where(eq(s.googleCalendars.workspaceId, ws.id));
    await db.delete(s.pages).where(eq(s.pages.workspaceId, ws.id));
    await db.delete(s.userConnections).where(eq(s.userConnections.workspaceId, ws.id));
    const { purgeAuditLog } = await import("../test-support/purge-audit");
    await purgeAuditLog(db, [ws.id]);
    await db.delete(s.users).where(eq(s.users.workspaceId, ws.id));
    await db.delete(s.workspaces).where(eq(s.workspaces.id, ws.id));
  }
});
