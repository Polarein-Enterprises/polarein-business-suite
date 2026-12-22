/*
 * 7.4 T2 against Postgres: getCalendarRange is the caller's own data only. Skipped without DATABASE_URL; run:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/range.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("getCalendarRange: own events only (Admin too), guest FORBIDDEN, 62 days, declined, cap flag, meeting drawn once", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const range = await import("./range");
  const svc = await import("../meetings/service");
  const { workspaces, users, userConnections, googleCalendars, calendarEvents, meetings } = schema;
  const tag = `zz-t2-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const admin = await person("admin", "admin");
    const ann = await person("ann", "member");
    const guest = await person("guest", "guest");
    const none = { tableItems: async () => ({ items: [], sources: [] }) };
    const day = new Date("2026-12-21T00:00:00Z");
    const at = (h: number) => new Date(day.getTime() + h * 3600_000);
    const R = { from: "2026-12-21T00:00:00Z", to: "2026-12-28T00:00:00Z" };

    const mk = async (u: typeof ann, label: string, shown = true) => {
      const [c] = await db.insert(userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: ["https://www.googleapis.com/auth/calendar"] }).returning();
      const [cal] = await db.insert(googleCalendars).values({ workspaceId: ws.id, userId: u.id, connectionId: c.id, googleId: `${label}@g`, name: label, accessRole: "owner", isShown: shown, lastSyncedAt: new Date(), syncState: "ok" }).returning();
      return cal;
    };
    const ev = async (calId: string, gid: string, title: string, h: number, o: Partial<typeof calendarEvents.$inferInsert> = {}) =>
      (await db.insert(calendarEvents).values({ workspaceId: ws.id, calendarId: calId, googleEventId: gid, title, startsAt: at(h), endsAt: at(h + 1), timeZone: "Asia/Kolkata", htmlLink: "https://x", etag: "e", googleUpdatedAt: new Date(), ...o }).returning())[0];
    const annCal = await mk(ann, "Ann");
    const adminCal = await mk(admin, "Admin");
    await ev(annCal.id, "a1", "Ann private", 5);
    await ev(adminCal.id, "d1", "Admin own", 6);
    await ev(annCal.id, "a2", "Ann declined", 7, { myResponse: "declined" });

    const titles = async (u: typeof ann, r = R) => (await range.getCalendarRange(u, r, none)).items.map((i) => i.title).sort();
    // Another person's events are never returned, Admin included.
    assert.deepEqual(await titles(admin), ["Admin own"]);
    assert.deepEqual(await titles(ann), ["Ann private"]);
    // Declined are hidden until the pref says show.
    await range.updateCalendarPrefs(ann, { showDeclined: true });
    assert.deepEqual(await titles(ann), ["Ann declined", "Ann private"]);
    await range.updateCalendarPrefs(ann, { showDeclined: false });
    // A calendar the person does not show draws nothing.
    await db.update(googleCalendars).set({ isShown: false }).where(eq(googleCalendars.id, annCal.id));
    assert.deepEqual(await titles(ann), []);
    await db.update(googleCalendars).set({ isShown: true }).where(eq(googleCalendars.id, annCal.id));

    // Guests are FORBIDDEN, everywhere.
    await assert.rejects(range.getCalendarRange(guest, R, none), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
    await assert.rejects(range.getCalendarSetup(guest), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
    await assert.rejects(range.updateCalendarPrefs(guest, { showWeekends: false }), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");

    // 62 days is the most; 63 and a backwards range are refused.
    assert.ok(await range.getCalendarRange(ann, { from: "2026-12-01T00:00:00Z", to: "2027-02-01T00:00:00Z" }, none));
    await assert.rejects(range.getCalendarRange(ann, { from: "2026-12-01T00:00:00Z", to: "2027-02-02T00:00:00Z" }, none), /at most 62 days/);
    await assert.rejects(range.getCalendarRange(ann, { from: R.to, to: R.from }, none), /end after/);
    await assert.rejects(range.getCalendarRange(ann, { from: "nope", to: R.to }, none));

    // The cap: one past 2,000 events flags truncated and returns 2,000.
    const annConn = (await db.select().from(userConnections).where(eq(userConnections.userId, ann.id)))[0];
    const big = (await db.insert(googleCalendars).values({ workspaceId: ws.id, userId: ann.id, connectionId: annConn.id, googleId: "big@g", name: "Big", accessRole: "owner", isShown: true }).returning())[0];
    const many = Array.from({ length: 2001 }, (_, i) => ({ workspaceId: ws.id, calendarId: big.id, googleEventId: `b${i}`, title: `b${i}`, startsAt: at(1 + (i % 100) * 0.5), endsAt: at(2 + (i % 100) * 0.5), timeZone: "Asia/Kolkata", htmlLink: "https://x", etag: "e", googleUpdatedAt: new Date() }));
    for (let i = 0; i < many.length; i += 500) await db.insert(calendarEvents).values(many.slice(i, i + 500));
    const capped = await range.getCalendarRange(ann, R, none);
    assert.equal(capped.truncated, true);
    assert.equal(capped.items.filter((i) => i.kind === "event").length, 2000);
    await db.delete(calendarEvents).where(eq(calendarEvents.calendarId, big.id));
    assert.equal((await range.getCalendarRange(ann, R, none)).truncated, false);

    // A meeting with a matching cached event is drawn once, as the meeting; a plain event stays.
    await ev(annCal.id, "gev-meet", "Standup (Google)", 9);
    const m = await svc.scheduleMeeting(ann, { title: `ZZ ${tag} Standup`, startsAt: at(9).toISOString(), endsAt: at(10).toISOString() });
    await db.update(meetings).set({ externalEventId: "gev-meet" }).where(eq(meetings.id, m.meetingId));
    const merged = (await range.getCalendarRange(ann, R, none)).items.filter((i) => i.title.includes("Standup"));
    assert.equal(merged.length, 1);
    assert.equal(merged[0].kind, "meeting");
    assert.equal(merged[0].colour, "purple");
    assert.deepEqual(merged[0].ref, { type: "meeting", meetingId: m.meetingId });
    // Nobody else sees Ann's planned meeting.
    assert.deepEqual((await range.getCalendarRange(admin, R, none)).items.filter((i) => i.kind === "meeting"), []);

    // Defaults: a prefs row and seven working-hours rows, once.
    const setup = await range.getCalendarSetup(ann);
    await range.ensureCalendarDefaults(ann);
    assert.equal(setup.workingHours.length, 7);
    assert.equal(setup.connection, "ok");
    assert.equal(setup.prefs.weekStartsOn, 1);
    assert.equal((await db.execute<{ n: number }>(sql`select count(*)::int n from calendar_working_hours where user_id = ${ann.id}`))[0].n, 7);
    await assert.rejects(range.updateCalendarPrefs(ann, { secondaryTimezone: "Mars/Olympus" }), /time zone/i);
    assert.equal((await range.updateCalendarPrefs(ann, { secondaryTimezone: "Europe/London", defaultView: "month" })).defaultView, "month");
  } finally {
    await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from calendar_events where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from google_calendars where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from user_connections where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from calendar_working_hours where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from calendar_prefs where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
