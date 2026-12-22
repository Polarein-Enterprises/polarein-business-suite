/*
 * 7.4 T8 against Postgres with a fake Google: create (twice = one event, Meet pending retry), 412 CONFLICT, ownership and
 * can_edit, the 100-guest limit, push calendars, delete choices, no real mail. Skipped without DATABASE_URL; run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/events.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

/** The readable text of an invitation mail: every base64 part decoded. */
const decodeMail = (raw: string) => [...Buffer.from(raw, "base64url").toString().matchAll(/\r\n\r\n([A-Za-z0-9+/=\r\n]{8,})\r\n/g)].map((m) => Buffer.from(m[1].replace(/\s/g, ""), "base64").toString()).join("\n");

type G = Record<string, any>;
function fakeGoogle() {
  const events = new Map<string, G>();
  const calls: { method: string; path: string; headers: Headers; body: any }[] = [];
  let etagN = 0;
  let pendingMeet = 0; // GETs that still answer "pending"
  const stamp = (e: G) => ({ ...e, etag: `"e${++etagN}"`, updated: new Date().toISOString(), htmlLink: `https://calendar.google.com/event?eid=${e.id}`, iCalUID: `${e.id}@google.com`, organizer: e.organizer ?? { email: "me@example.com", self: true } });
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: u.pathname + u.search, headers, body });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.host === "gmail.googleapis.com") return json({ id: "m1" });
    if (u.pathname.endsWith("/freeBusy")) return json({ calendars: Object.fromEntries(body.items.map((i: { id: string }) => [i.id, i.id.startsWith("hidden") ? { errors: [{ reason: "notFound" }] } : { busy: [] }])) });
    const m = /\/events(?:\/([^/]+))?$/.exec(u.pathname);
    const id = m?.[1] ? decodeURIComponent(m[1]) : undefined;
    if (method === "POST") {
      if (events.has(body.id)) return json({}, 409);
      const e = stamp({ ...body, conferenceData: body.conferenceData ? { createRequest: { status: { statusCode: "pending" } } } : undefined, attendees: body.attendees?.map((a: G) => ({ ...a, responseStatus: "needsAction" })), start: { ...body.start, dateTime: body.start.dateTime && body.start.dateTime + "+05:30" }, end: { ...body.end, dateTime: body.end.dateTime && body.end.dateTime + "+05:30" } });
      events.set(body.id, e);
      return json(e);
    }
    const cur = id ? events.get(id) : undefined;
    if (!cur) return json({}, 404);
    if (method === "GET") {
      if (cur.conferenceData?.createRequest && pendingMeet-- <= 0) return json({ ...cur, conferenceData: undefined, hangoutLink: "https://meet.google.com/abc-defg-hij" });
      return json(cur);
    }
    if (method === "DELETE") return (events.delete(id!), json({}, 204));
    if (method === "PATCH") {
      if (headers.get("If-Match") && headers.get("If-Match") !== cur.etag) return json({}, 412);
      const off = (t?: G) => (t?.dateTime && !/[+-]\d\d:\d\d$|Z$/.test(t.dateTime) ? { ...t, dateTime: t.dateTime + "+05:30" } : t);
      const e = stamp({ ...cur, ...body, ...(body.start ? { start: off(body.start) } : {}), ...(body.end ? { end: off(body.end) } : {}) });
      events.set(id!, e);
      return json(e);
    }
    return json({}, 400);
  }) as typeof fetch;
  return { f, events, calls, setPending: (n: number) => (pendingMeet = n), editElsewhere: (id: string, patch: G) => events.set(id, { ...events.get(id)!, ...patch, etag: `"e${++etagN}"` }) };
}

test("Google events: create, save twice, conflict, ownership, limits, delete", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const ev = await import("./events");
  const fb = await import("./freebusy");
  const { workspaces, users, userConnections, googleCalendars, calendarEvents } = schema;
  const tag = `zz-t8-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`.toLowerCase(), name: `ZZ ${name}`, role }).returning())[0];
    const me = await person("me", "member");
    const other = await person("other", "member");
    const client = await person("client", "guest");
    const conn = async (u: typeof me, scopes: string[]) => (await db.insert(userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes }).returning())[0];
    const myConn = await conn(me, ["https://www.googleapis.com/auth/calendar", "https://www.googleapis.com/auth/gmail.send"]);
    const otherConn = await conn(other, ["https://www.googleapis.com/auth/calendar"]);
    const cal = async (u: typeof me, c: typeof myConn, googleId: string, role: "owner" | "reader", extra: Partial<typeof googleCalendars.$inferInsert> = {}) => (await db.insert(googleCalendars).values({ workspaceId: ws.id, userId: u.id, connectionId: c.id, googleId, name: `ZZ ${googleId}`, accessRole: role, ...extra }).returning())[0];
    const mine = await cal(me, myConn, "me@example.com", "owner", { isPrimary: true });
    const readonly = await cal(me, myConn, "ro@example.com", "reader");
    const push = await cal(me, myConn, "push@example.com", "owner", { isPushCalendar: true });
    const theirs = await cal(other, otherConn, "other@example.com", "owner", { isPrimary: true });

    const g = fakeGoogle();
    const mails: string[] = [];
    const deps = { cf: { fetch: g.f, token: async () => ({ ok: true as const, token: "t" }), sleep: async () => {} }, sleep: async () => {}, sendMail: async (_c: unknown, raw: string) => (mails.push(decodeMail(raw)), null) };
    const input = (over: Record<string, unknown> = {}) => ({ requestId: "abcde12345", calendarId: mine.id, title: "ZZ event", start: "2026-12-22T10:00:00+05:30", end: "2026-12-22T10:30:00+05:30", allDay: false, guests: ["a@example.com", "b@example.com"], addMeet: true, repeat: "none" as const, ...over });

    // Create with two guests and Meet; the pending Meet link is read again until it shows; invitations leave from the organiser's Gmail.
    g.setPending(2);
    const made = await ev.createEvent(me, input(), deps);
    assert.equal(made.event.conferenceUrl, "https://meet.google.com/abc-defg-hij");
    assert.equal(made.event.guests.length, 2);
    assert.equal(mails.length, 1);
    assert.match(mails[0], /METHOD:REQUEST/);
    const post = g.calls.find((c) => c.method === "POST")!;
    assert.match(post.path, /sendUpdates=none/);
    assert.match(post.path, /conferenceDataVersion=1/);
    assert.deepEqual(post.body.start, { dateTime: "2026-12-22T10:00:00", timeZone: "Asia/Kolkata" });

    // Save twice: Google answers 409, the event is read back, no second event, no second mail.
    const again = await ev.createEvent(me, input(), deps);
    assert.equal(again.event.id, made.event.id);
    assert.equal((await db.select().from(calendarEvents).where(eq(calendarEvents.calendarId, mine.id))).length, 1);
    assert.equal(mails.length, 1);

    // A 412 keeps the other edit: nothing of ours is written, the cache shows Google's version, the result is CONFLICT.
    const ref = { calendarId: mine.id, eventId: made.event.id };
    g.editElsewhere("abcde12345", { summary: "Changed in Google" });
    await assert.rejects(ev.updateEvent(me, ref, { title: "My edit" }, "this", made.event.etag, deps), (e: any) => e.code === "CONFLICT");
    assert.equal((await ev.getEvent(me, ref)).title, "Changed in Google");
    const ok = await ev.updateEvent(me, ref, { title: "Second try" }, "this", undefined, deps);
    assert.equal(ok.event.title, "Second try");
    const patch = g.calls.filter((c) => c.method === "PATCH").at(-1)!;
    assert.deepEqual(patch.body, { summary: "Second try" }); // changed fields only
    assert.ok(patch.headers.get("If-Match"));

    // Drag with a stale `previous` is CONFLICT; a good one moves it.
    const was = { start: made.event.start, end: made.event.end, allDay: false };
    await assert.rejects(ev.moveEvent(me, ref, { start: "2026-12-22T12:00:00+05:30", end: "2026-12-22T12:30:00+05:30", allDay: false, previous: { ...was, start: "2026-12-20T00:00:00Z" } }, "this", deps), (e: any) => e.code === "CONFLICT");
    const moved = await ev.moveEvent(me, ref, { start: "2026-12-22T12:00:00+05:30", end: "2026-12-22T12:30:00+05:30", allDay: false, previous: was }, "this", deps);
    assert.equal(moved.event.start, new Date("2026-12-22T12:00:00+05:30").toISOString());

    // Ownership: another person's calendar and events are not found; a read-only or push calendar cannot be written.
    await assert.rejects(ev.createEvent(other, input({ requestId: "vvvvv00001" }), deps), (e: any) => e.code === "NOT_FOUND");
    await assert.rejects(ev.getEvent(other, { calendarId: mine.id, eventId: made.event.id }), (e: any) => e.code === "NOT_FOUND");
    await assert.rejects(ev.getEvent(other, { calendarId: theirs.id, eventId: made.event.id }), (e: any) => e.code === "NOT_FOUND");
    await assert.rejects(ev.createEvent(me, input({ requestId: "vvvvv00002", calendarId: readonly.id }), deps), (e: any) => e.code === "FORBIDDEN");
    await assert.rejects(ev.createEvent(me, input({ requestId: "vvvvv00003", calendarId: push.id }), deps), (e: any) => e.code === "FORBIDDEN");
    assert.ok(!(await fb.getDefaults(me)).calendars.some((c) => c.id === push.id || c.id === readonly.id));

    // No Edit without can_edit; a hand-made call is FORBIDDEN and Google is not called.
    await db.update(calendarEvents).set({ canEdit: false }).where(eq(calendarEvents.id, made.event.id));
    const before = g.calls.length;
    for (const run of [() => ev.updateEvent(me, ref, { title: "x" }, "this", undefined, deps), () => ev.moveEvent(me, ref, { start: was.start, end: was.end, allDay: false, previous: was }, "this", deps)]) await assert.rejects(run(), (e: any) => e.code === "FORBIDDEN");
    assert.equal(g.calls.length, before);
    assert.equal((await ev.getEvent(me, ref)).readOnlyReason?.startsWith("Only"), true);

    // 100 guests is the limit.
    const many = (n: number) => Array.from({ length: n }, (_, i) => `g${i}@example.com`);
    await assert.rejects(ev.createEvent(me, input({ requestId: "limit00001", guests: many(101) }), deps), (e: any) => e.name === "ZodError");
    assert.equal((await ev.createEvent(me, input({ requestId: "limit00002", guests: many(100), addMeet: false }), deps)).event.guests.length, 100);

    // Delete: "Don't send" mails nobody; "Send" mails one CANCEL; without gmail.send, Send is refused.
    mails.length = 0;
    await db.update(calendarEvents).set({ canEdit: true }).where(eq(calendarEvents.id, made.event.id));
    const d1 = await ev.deleteEvent(me, ref, "this", false, deps);
    assert.deepEqual(d1, {});
    assert.equal(mails.length, 0);
    assert.ok(!g.events.has("abcde12345"));
    assert.equal((await db.select().from(calendarEvents).where(eq(calendarEvents.id, made.event.id)))[0].deletedAt !== null, true);
    const second = await ev.createEvent(me, input({ requestId: "cancel0001", addMeet: false }), deps);
    mails.length = 0;
    await ev.deleteEvent(me, { calendarId: mine.id, eventId: second.event.id }, "this", true, deps);
    assert.equal(mails.length, 1);
    assert.match(mails[0], /METHOD:CANCEL/);
    // Someone else's event: removed from the person's own calendar, nobody mailed.
    g.events.set("theirs0001", { id: "theirs0001", etag: '"x"', summary: "Theirs", start: { dateTime: "2026-12-23T10:00:00+05:30" }, end: { dateTime: "2026-12-23T11:00:00+05:30" }, organizer: { email: "boss@example.com" }, attendees: [{ email: "boss@example.com", organizer: true }, { email: me.email, self: true }, { email: "x@example.com" }] });
    const [inv] = await db.insert(calendarEvents).values({ workspaceId: ws.id, calendarId: mine.id, googleEventId: "theirs0001", title: "Theirs", startsAt: new Date("2026-12-23T04:30:00Z"), endsAt: new Date("2026-12-23T05:30:00Z"), timeZone: "Asia/Kolkata", attendees: [{ email: "boss@example.com", organizer: true }, { email: me.email, self: true }, { email: "x@example.com" }], htmlLink: "x", etag: '"x"', googleUpdatedAt: new Date() }).returning();
    mails.length = 0;
    await ev.deleteEvent(me, { calendarId: mine.id, eventId: inv.id }, "this", true, deps);
    assert.equal(mails.length, 0);
    await db.update(userConnections).set({ scopes: ["https://www.googleapis.com/auth/calendar"] }).where(eq(userConnections.id, myConn.id));
    const third = await ev.createEvent(me, input({ requestId: "cancel0002", addMeet: false }), deps);
    assert.match(third.warning ?? "", /Reconnect Google/);
    await assert.rejects(ev.deleteEvent(me, { calendarId: mine.id, eventId: third.event.id }, "this", true, deps), (e: any) => e.code === "VALIDATION");
    assert.ok(g.events.has("cancel0002")); // refused before Google was asked
    assert.ok(!g.calls.some((c) => c.method === "POST" && c.path.includes("gmail")));

    // Guest search: members only, never a client; typed full email is an outside guest; free/busy unknown never blocks.
    const hits = await fb.searchAttendees(me, "zz");
    assert.ok(hits.some((h) => h.email === other.email && !h.outside));
    assert.ok(!hits.some((h) => h.email === client.email));
    assert.deepEqual((await fb.searchAttendees(me, "new@outside.org")).map((h) => h.outside), [true]);
    const busy = await fb.getFreeBusy(me, ["hidden@example.com"], "2026-12-22T00:00:00Z", "2026-12-23T00:00:00Z", deps);
    assert.equal(busy["hidden@example.com"].state, "unknown");
    const slots = await fb.findSlots(me, [other.email, "hidden@example.com"], 30, "2026-12-22T00:00:00Z", deps);
    assert.ok(slots.length > 0 && slots.length <= 5);

    // Working hours and defaults round trip.
    await fb.setWorkingHours(me, [{ weekday: 1, isWorking: true, start: "09:00", end: "12:00" }]);
    assert.equal((await fb.getWorkingHours(me))[1].end, "12:00");
    await assert.rejects(fb.setDefaults(me, { defaultEventCalendarId: push.id }), (e: any) => e.code === "FORBIDDEN");
    assert.equal((await fb.setDefaults(me, { defaultDurationMin: 45, defaultAddMeet: false })).durationMin, 45);

    // "All events" on a repeating event reads the calendar back at once (one list call), instead of only flagging it for later.
    const master = await ev.createEvent(me, input({ requestId: "mastr12345", guests: [], addMeet: false }), deps);
    g.events.set("mastr12345_20261223", { ...g.events.get("mastr12345")!, id: "mastr12345_20261223", recurringEventId: "mastr12345" });
    const [occ] = await db.insert(calendarEvents).values({ workspaceId: ws.id, calendarId: mine.id, googleEventId: "mastr12345_20261223", recurringEventId: "mastr12345", title: "ZZ event", isAllDay: false, startsAt: new Date("2026-12-23T04:30:00Z"), endsAt: new Date("2026-12-23T05:00:00Z"), timeZone: "Asia/Kolkata", canEdit: true, etag: "", htmlLink: "", googleUpdatedAt: new Date() }).returning();
    await db.update(schema.googleCalendars).set({ isShown: true }).where(eq(schema.googleCalendars.id, mine.id));
    await db.update(schema.userConnections).set({ status: "connected" }).where(eq(schema.userConnections.id, myConn.id));
    const callsBefore = g.calls.length;
    await ev.updateEvent(me, { calendarId: mine.id, eventId: occ.id }, { title: "ZZ series" }, "all", undefined, deps);
    assert.ok(g.calls.slice(callsBefore).some((c) => c.method === "GET" && /\/events\?/.test(c.path)), "the calendar is re-read at once");
    assert.ok(master.event.id);
  } finally {
    await db.delete(schema.calendarPrefs).where(eq(schema.calendarPrefs.workspaceId, ws.id));
    await db.delete(schema.calendarWorkingHours).where(eq(schema.calendarWorkingHours.workspaceId, ws.id));
    await db.delete(schema.calendarEvents).where(eq(schema.calendarEvents.workspaceId, ws.id));
    await db.delete(schema.googleCalendars).where(eq(schema.googleCalendars.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  }
});
