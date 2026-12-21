/*
 * 7.4 T3 against Postgres: the 25 limit, off clears cache and tokens, colour is per person, default must be writable and own,
 * nobody touches another person's calendar. Google is a fake. Run: pnpm exec tsx --env-file=.env --test src/server/calendar/shown.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c;

test("choose calendars (CA-9)", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const shown = await import("./shown");
  const { workspaces, users, userConnections, googleCalendars: gc, calendarEvents, calendarPrefs } = schema;
  const tag = `zz-t3-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const mk = async (n: string) => {
      const [u] = await db.insert(users).values({ workspaceId: ws.id, email: `${n}-${tag}@example.com`, name: n, role: "member" }).returning();
      const [c] = await db.insert(userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email }).returning();
      return { u, c };
    };
    const a = await mk("a");
    const b = await mk("b");
    const cal = async (p: typeof a, i: number, extra: Partial<typeof gc.$inferInsert> = {}) =>
      (await db.insert(gc).values({ workspaceId: ws.id, userId: p.u.id, connectionId: p.c.id, googleId: `g${i}`, name: `Cal ${i}`, accessRole: "owner", ...extra }).returning())[0];
    const log: string[] = [];
    const deps = { fullSync: async (c: { name: string }) => void log.push(`sync ${c.name}`), startWatch: async (c: { name: string }) => void log.push(`watch ${c.name}`), stopWatch: async (c: { name: string }) => void log.push(`stop ${c.name}`), syncList: async () => {} };

    const first = await cal(a, 0, { isPrimary: true });
    // On: shown, full sync and watch.
    await shown.setCalendarShown(a.u, first.id, { isShown: true }, deps);
    assert.deepEqual(log, ["sync Cal 0", "watch Cal 0"]);

    // Off: stops the watch, deletes the cache, clears every token.
    await db.update(gc).set({ syncToken: "tok", windowStart: new Date(), windowEnd: new Date(), lastSyncedAt: new Date(), watchResourceId: "r", watchExpiresAt: new Date() }).where(eq(gc.id, first.id));
    await db.insert(calendarEvents).values({ workspaceId: ws.id, calendarId: first.id, googleEventId: "e1", title: "ZZ", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", htmlLink: "https://x", etag: "1", googleUpdatedAt: new Date() });
    await shown.setCalendarShown(a.u, first.id, { isShown: false }, deps);
    const [off] = await db.select().from(gc).where(eq(gc.id, first.id));
    assert.equal(off.isShown, false);
    assert.equal(off.syncToken, null);
    assert.equal(off.lastSyncedAt, null);
    assert.equal(off.watchResourceId, null);
    assert.equal((await db.select().from(calendarEvents).where(eq(calendarEvents.calendarId, first.id))).length, 0);
    assert.ok(log.includes("stop Cal 0"));

    // 25 limit: the 26th is refused with the message.
    const many = [first];
    for (let i = 1; i < 26; i++) many.push(await cal(a, i));
    for (let i = 0; i < 25; i++) await shown.setCalendarShown(a.u, many[i].id, { isShown: true }, deps);
    await assert.rejects(shown.setCalendarShown(a.u, many[25].id, { isShown: true }, deps), (e: Error) => code("LIMIT")(e) && e.message === shown.LIMIT_MESSAGE);
    await shown.setCalendarShown(a.u, many[0].id, { isShown: false }, deps);
    await shown.setCalendarShown(a.u, many[25].id, { isShown: true }, deps); // one off makes room

    // A push calendar cannot be turned on.
    const push = await cal(b, 100, { isPushCalendar: true });
    await assert.rejects(shown.setCalendarShown(b.u, push.id, { isShown: true }, deps), code("VALIDATION"));

    // Colour is per person: b's calendar is untouched by a, and a cannot reach it at all.
    const bCal = await cal(b, 101);
    await assert.rejects(shown.setCalendarShown(a.u, bCal.id, { colourOverride: "red" }, deps), code("NOT_FOUND"));
    await assert.rejects(shown.setCalendarShown(a.u, bCal.id, { isShown: true }, deps), code("NOT_FOUND"));
    await shown.setCalendarShown(b.u, bCal.id, { colourOverride: "red" }, deps);
    const colours = await db.select({ id: gc.id, o: gc.colourOverride }).from(gc).where(inArray(gc.id, [bCal.id, many[1].id]));
    assert.equal(colours.find((c) => c.id === bCal.id)?.o, "red");
    assert.equal(colours.find((c) => c.id === many[1].id)?.o, null);
    await shown.setCalendarShown(b.u, bCal.id, { colourOverride: null }, deps); // reset
    assert.equal((await db.select().from(gc).where(eq(gc.id, bCal.id)))[0].colourOverride, null);
    assert.ok(!(await shown.listCalendars(a.u)).some((c) => c.id === bCal.id));

    // Default calendar: own and writable only; null returns to primary.
    const reader = await cal(b, 102, { accessRole: "reader" });
    await assert.rejects(shown.setDefaultCalendar(b.u, reader.id), code("VALIDATION"));
    await assert.rejects(shown.setDefaultCalendar(b.u, push.id), code("VALIDATION"));
    await assert.rejects(shown.setDefaultCalendar(a.u, bCal.id), code("NOT_FOUND"));
    await shown.setDefaultCalendar(b.u, bCal.id);
    assert.equal((await shown.listCalendars(b.u)).find((c) => c.isDefault)?.id, bCal.id);
    await shown.setDefaultCalendar(b.u, null);
    assert.equal((await db.select().from(calendarPrefs).where(eq(calendarPrefs.userId, b.u.id)))[0].defaultEventCalendarId, null);

    // Groups: mine first, primary first.
    const list = await shown.listCalendars(a.u);
    assert.equal(list[0].id, first.id);
    assert.ok(list.every((c) => c.group === "mine"));
  } finally {
    await db.delete(calendarPrefs).where(eq(calendarPrefs.workspaceId, ws.id));
    await db.delete(gc).where(eq(gc.workspaceId, ws.id));
    await db.delete(userConnections).where(eq(userConnections.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
