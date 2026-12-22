/*
 * 7.4 T12 against Postgres: My day (PBS-7.4.13). Own Google events only, another person's absent (Admin included), a meeting
 * the viewer isn't on absent, an event that is already a PBS meeting drawn once, the overdue rule, guests FORBIDDEN.
 * Table rows come from an injected fake that returns rows per viewer, like tableItemsInRange does. Skipped without DATABASE_URL; run:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/my-day.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("My day: own events, visible meetings, overdue rule, guests FORBIDDEN", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { getMyDay } = await import("./my-day");
  const { workspaces, users, userConnections, googleCalendars, calendarEvents, pages, meetings, meetingAttendees } = schema;
  const tag = `zz-t12-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const me = await person("me", "member");
    const other = await person("other", "member");
    const admin = await person("admin", "admin");
    const guest = await person("guest", "guest");

    const calendar = async (u: typeof me, name: string) => {
      const [c] = await db.insert(userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: [], accessSealed: "x", refreshSealed: "x", expiresAt: new Date(Date.now() + 3600_000) }).returning();
      const [g] = await db.insert(googleCalendars).values({ workspaceId: ws.id, userId: u.id, connectionId: c.id, googleId: `${name}-${tag}`, name, accessRole: "owner", isShown: true }).returning();
      return g;
    };
    const myCal = await calendar(me, "My calendar");
    const otherCal = await calendar(other, "Other calendar");
    const event = async (calendarId: string, title: string, start: string, end: string, extra: Partial<typeof calendarEvents.$inferInsert> = {}) =>
      (await db.insert(calendarEvents).values({ workspaceId: ws.id, calendarId, googleEventId: `${title}-${tag}`, title, startsAt: new Date(start), endsAt: new Date(end), timeZone: "Asia/Kolkata", htmlLink: "https://calendar.google.com/x", etag: "1", googleUpdatedAt: new Date(), ...extra }).returning())[0];

    const now = new Date("2026-12-21T04:00:00Z"); // 09:30 on 21 Dec in Kolkata
    await event(myCal.id, "Standup", "2026-12-21T04:30:00Z", "2026-12-21T05:00:00Z", { conferenceUrl: "https://meet.google.com/abc-defg-hij" });
    await event(myCal.id, "Yesterday", "2026-12-20T04:30:00Z", "2026-12-20T05:00:00Z");
    await event(myCal.id, "Offsite", "2026-12-20T18:30:00Z", "2026-12-21T18:30:00Z", { isAllDay: true, startDate: "2026-12-21", endDate: "2026-12-22" });
    await event(myCal.id, "Declined", "2026-12-21T06:00:00Z", "2026-12-21T07:00:00Z", { myResponse: "declined" });
    await event(otherCal.id, "Secret one-to-one", "2026-12-21T05:00:00Z", "2026-12-21T06:00:00Z");
    await event(myCal.id, "Planning call", "2026-12-21T10:00:00Z", "2026-12-21T11:00:00Z"); // also a PBS meeting below

    const meeting = async (owner: typeof me, title: string, heldAt: string, extra: Partial<typeof meetings.$inferInsert> = {}) => {
      const [p] = await db.insert(pages).values({ workspaceId: ws.id, title, kind: "meeting", position: "a0", createdBy: owner.id, ownerId: owner.id }).returning();
      const [m] = await db.insert(meetings).values({ id: p.id, workspaceId: ws.id, mode: "online", language: "en", status: "scheduled", ownerUserId: owner.id, heldAt: new Date(heldAt), scheduledEnd: new Date(new Date(heldAt).getTime() + 3600_000), contextType: "personal", ...extra }).returning();
      return m;
    };
    const mine = await meeting(me, "Client call", "2026-12-21T11:00:00Z");
    const planning = await meeting(me, "Planning call", "2026-12-21T10:00:00Z", { externalEventId: `Planning call-${tag}` });
    const invited = await meeting(other, "Invited call", "2026-12-21T12:00:00Z");
    await db.insert(meetingAttendees).values({ meetingId: invited.id, userId: me.id, displayName: "me", addedBy: other.id });
    const private_ = await meeting(other, "Private call", "2026-12-21T13:00:00Z");
    assert.ok(mine && planning && private_);

    const day = (d: string, over: Record<string, unknown> = {}) => ({ id: `row-${d}`, kind: "table" as const, title: `due ${d}`, start: d, allDay: true, colour: "orange" as const, ...over });
    const seen: string[] = [];
    const tableItems = async (u: { id: string }) => {
      seen.push(u.id);
      const rows = u.id === me.id
        ? [day("2026-12-18", { done: false }), day("2026-12-17", { done: true }), day("2026-12-16", { done: null }), day("2026-12-21", { done: false }), { ...day("2026-12-21", { done: false }), id: "private-row", title: "Salary review" }]
        : [day("2026-12-21", { done: false })]; // the person who cannot open "Salary review" is never given it by T5
      return { items: rows, sources: [] };
    };

    const r = await getMyDay(me, { tableItems }, now);
    const titles = (xs: { title: string }[]) => xs.map((i) => i.title);
    assert.deepEqual(titles(r.overdue), ["due 2026-12-18"]); // complete and no-Status rows are not overdue
    const today = titles(r.today);
    // all-day first (the Offsite and today's rows), then time order; Yesterday, Declined, the other person's event are absent
    assert.deepEqual(today.slice(0, 3).sort(), ["Offsite", "Salary review", "due 2026-12-21"].sort());
    assert.deepEqual(today.slice(3), ["Standup", "Planning call", "Client call", "Invited call"]);
    for (const t of ["Yesterday", "Declined", "Secret one-to-one", "Private call"]) assert.ok(!today.includes(t), `${t} must be absent`);
    // the Google event that is already a PBS meeting is drawn once, as the meeting
    const planningItems = r.today.filter((i) => i.title === "Planning call");
    assert.equal(planningItems.length, 1);
    assert.equal(planningItems[0].kind, "meeting");
    const standup = r.today.find((i) => i.title === "Standup")!;
    assert.equal(standup.meet, true);
    assert.equal(standup.joinUrl, "https://meet.google.com/abc-defg-hij");
    assert.equal(standup.sourceLine, "My calendar");

    // Another person's Google calendar is never read, Admin included; each viewer's rows come from their own call.
    const adminDay = await getMyDay(admin, { tableItems }, now);
    assert.ok(!titles(adminDay.today).some((t) => ["Standup", "Secret one-to-one", "Client call"].includes(t)));
    const otherDay = await getMyDay(other, { tableItems }, now);
    assert.ok(titles(otherDay.today).includes("Secret one-to-one"));
    assert.ok(!titles(otherDay.today).includes("Standup"));
    assert.ok(!titles(otherDay.today).includes("Salary review"));
    assert.deepEqual(seen, [me.id, admin.id, other.id]);

    // Guests have no My day (decision 18).
    await assert.rejects(getMyDay(guest, { tableItems }, now), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
    assert.equal(seen.length, 3);
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    for (const id of ids) await db.delete(meetingAttendees).where(eq(meetingAttendees.addedBy, id));
    await db.delete(meetings).where(eq(meetings.workspaceId, ws.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(calendarEvents).where(eq(calendarEvents.workspaceId, ws.id));
    await db.delete(googleCalendars).where(eq(googleCalendars.workspaceId, ws.id));
    await db.delete(userConnections).where(eq(userConnections.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
