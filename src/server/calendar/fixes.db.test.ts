/*
 * 7.3/7.4 audit fixes against Postgres with a fake Google: what the guests are mailed (one occurrence, series, all-day,
 * removed guests), "All events" timed to all-day, no repeated Gmail send, a stuck calendar not holding up the others,
 * My day, the range overlap, held dates and shared-calendar rights. Skipped without DATABASE_URL; run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/fixes.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { event as vevent, offsetFrom, parseIcs, prop, type Comp } from "../../lib/calendar/ics-parse";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;

/** The invitation's .ics, unfolded. */
const ics = (raw: string) => [...Buffer.from(raw, "base64url").toString().matchAll(/\r\n\r\n([A-Za-z0-9+/=\r\n]{8,})\r\n/g)].map((m) => Buffer.from(m[1].replace(/\s/g, ""), "base64").toString()).find((t) => t.startsWith("BEGIN:VCALENDAR"))!.replace(/\r\n /g, "");
const subject = (raw: string) => /Subject: ((?:[^\r\n]+\r\n )*[^\r\n]+)/.exec(Buffer.from(raw, "base64url").toString())![1].replace(/\r\n /g, "").replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, "base64").toString());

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

async function load() {
  const { db, schema } = await import("../db");
  return { db, schema, ev: await import("./events"), sync: await import("./sync"), range: await import("./range"), day: await import("./my-day"), push: await import("./push-calendars"), svc: await import("../meetings/service") };
}
let x: Awaited<ReturnType<typeof load>>;
let ws: { id: string };
const tag = `zz-fix734-${Date.now()}`;
type User = Parameters<Awaited<ReturnType<typeof load>>["ev"]["createEvent"]>[0] & Parameters<Awaited<ReturnType<typeof load>>["svc"]["startMeeting"]>[0];
type Cal = { id: string };

before(async () => {
  if (skip) return;
  x = await load();
  [ws] = await x.db.insert(x.schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
});
after(async () => {
  if (x) {
    for (const t of ["notifications", "pages"]) {
      if (t === "pages") await purgeAuditLog(x.db, [ws.id]);
      await x.db.execute(sql.raw(`delete from ${t} where workspace_id = '${ws.id}'`)).catch(() => undefined);
    }
    await x.db.delete(x.schema.workspaces).where(eq(x.schema.workspaces.id, ws.id)).catch(() => undefined);
    await x.db.delete(x.schema.users).where(eq(x.schema.users.workspaceId, ws.id)).catch(() => undefined);
  }
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

async function person(name: string, role: "admin" | "member" = "member") {
  const email = `${name}-${tag}@example.com`;
  const [u] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email, name: `ZZ ${name}`, role }).returning();
  const [c] = await x.db.insert(x.schema.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: email, scopes: ["https://www.googleapis.com/auth/calendar", "https://www.googleapis.com/auth/gmail.send"], accessSealed: "x", refreshSealed: "x", expiresAt: new Date(Date.now() + 3600_000) }).returning();
  const [cal] = await x.db.insert(x.schema.googleCalendars).values({ workspaceId: ws.id, userId: u.id, connectionId: c.id, googleId: "me@example.com", name: "Mine", accessRole: "owner", isPrimary: true, isShown: true }).returning();
  return { user: u as unknown as User, cal, conn: c };
}
const ready = async () => ({ ok: true as const, token: "t" });
function google() {
  const g = fakeGoogle();
  const mails: string[] = [];
  const deps = { cf: { fetch: g.f, token: ready, sleep: async () => {} }, sleep: async () => {}, sendMail: async (_c: unknown, raw: string) => (mails.push(raw), null) };
  return { ...g, mails, deps };
}
let n = 0;
const input = (cal: Cal, over: Record<string, unknown> = {}) => ({ requestId: `abcde${String(++n).padStart(5, "0")}`, calendarId: cal.id, title: "ZZ event", start: "2026-12-10T10:00:00+05:30", end: "2026-12-10T10:30:00+05:30", allDay: false, guests: ["a@example.com", "b@example.com"], addMeet: false, repeat: "none" as const, ...over });

/** A cached occurrence of a fake series, as the sync would have stored it, with the master in the fake Google. */
async function series(g: ReturnType<typeof google>, cal: Cal, who: User) {
  const made = await x.ev.createEvent(who, input(cal, { repeat: "week" }), g.deps);
  const master = made.event.googleEventId;
  const occId = `${master}_20261217T043000Z`;
  g.events.set(occId, { ...g.events.get(master)!, id: occId, recurrence: undefined, recurringEventId: master, start: { dateTime: "2026-12-17T10:00:00+05:30", timeZone: "Asia/Kolkata" }, end: { dateTime: "2026-12-17T10:30:00+05:30", timeZone: "Asia/Kolkata" } });
  const [row] = await x.db.select().from(x.schema.calendarEvents).where(eq(x.schema.calendarEvents.id, made.event.id));
  const { id: _id, ...copy } = row;
  const [occ] = await x.db.insert(x.schema.calendarEvents).values({ ...copy, googleEventId: occId, recurringEventId: master, startsAt: new Date("2026-12-17T04:30:00Z"), endsAt: new Date("2026-12-17T05:00:00Z") }).returning();
  g.mails.length = 0;
  return { master, made, ref: { calendarId: cal.id, eventId: occ.id } };
}

test("a weekly invitation carries its rule; moving the series or one occurrence tells the guests which", { skip, timeout: 120_000 }, async () => {
  const me = await person("weekly");
  const g = google();
  await x.ev.createEvent(me.user, input(me.cal, { repeat: "week" }), g.deps);
  assert.match(ics(g.mails[0]), /RRULE:FREQ=WEEKLY;BYDAY=TH/);
  assert.match(ics(g.mails[0]), /DTSTART;TZID=Asia\/Kolkata:20261210T100000/);

  const s = await series(g, me.cal, me.user);
  await x.ev.updateEvent(me.user, s.ref, { when: { allDay: false, start: "2026-12-17T12:00:00+05:30", end: "2026-12-17T12:30:00+05:30" } }, "all", undefined, g.deps);
  assert.equal(g.mails.length, 1, "the series was moved: guests hear of it");
  assert.match(ics(g.mails[0]), /RRULE:/);
  assert.doesNotMatch(ics(g.mails[0]), /RECURRENCE-ID/);

  g.mails.length = 0;
  await x.ev.updateEvent(me.user, s.ref, { title: "Only this one" }, "this", undefined, g.deps);
  assert.match(ics(g.mails[0]), /RECURRENCE-ID:20261217T043000Z/);
  assert.doesNotMatch(ics(g.mails[0]), /RRULE:/);
});

test("deleting one occurrence cancels only that one", { skip, timeout: 60_000 }, async () => {
  const me = await person("delete-one");
  const g = google();
  const s = await series(g, me.cal, me.user);
  await x.ev.deleteEvent(me.user, s.ref, "this", true, g.deps);
  assert.match(ics(g.mails[0]), /METHOD:CANCEL/);
  assert.match(ics(g.mails[0]), /RECURRENCE-ID:20261217T043000Z/);
});

test("all-day invitations and cancellations are dates, not midnight UTC", { skip, timeout: 60_000 }, async () => {
  const me = await person("allday");
  const g = google();
  const made = await x.ev.createEvent(me.user, input(me.cal, { allDay: true, start: "2026-12-10", end: "2026-12-11" }), g.deps);
  await x.ev.deleteEvent(me.user, { calendarId: me.cal.id, eventId: made.event.id }, "this", true, g.deps);
  for (const m of g.mails) {
    assert.match(ics(m), /DTSTART;VALUE=DATE:20261210\r\nDTEND;VALUE=DATE:20261211/);
    assert.match(subject(m), /@ Thu 10 Dec 2026$/);
  }
  assert.equal(g.mails.length, 2);
});

test("changing the guests keeps the others' answers and cancels the ones removed", { skip, timeout: 60_000 }, async () => {
  const me = await person("guests");
  const g = google();
  const made = await x.ev.createEvent(me.user, input(me.cal), g.deps);
  const id = made.event.googleEventId;
  g.events.set(id, { ...g.events.get(id)!, attendees: [{ email: "me@x.com", organizer: true, self: true, responseStatus: "accepted" }, { email: "a@example.com", responseStatus: "accepted", optional: true }, { email: "b@example.com", responseStatus: "declined" }] });
  g.mails.length = 0;
  await x.ev.updateEvent(me.user, { calendarId: me.cal.id, eventId: made.event.id }, { guests: ["a@example.com", "c@example.com"] }, "this", undefined, g.deps);
  const sent = g.calls.filter((c) => c.method === "PATCH").at(-1)!.body.attendees;
  assert.deepEqual(sent, [{ email: "me@x.com", organizer: true, self: true, responseStatus: "accepted" }, { email: "a@example.com", responseStatus: "accepted", optional: true }, { email: "c@example.com" }]);
  const cancel = g.mails.map(ics).find((t) => t.includes("METHOD:CANCEL"))!;
  assert.match(cancel, /mailto:b@example\.com/);
  assert.doesNotMatch(cancel, /mailto:a@example\.com/);
});

test('"All events" from timed to all-day and back keeps the series on its own first day', { skip, timeout: 60_000 }, async () => {
  const me = await person("kind");
  const g = google();
  const s = await series(g, me.cal, me.user);
  await x.ev.updateEvent(me.user, s.ref, { when: { allDay: true, start: "2026-12-17", end: "2026-12-18" } }, "all", undefined, g.deps);
  const patch = () => g.calls.filter((c) => c.method === "PATCH" && c.path.includes(`/events/${s.master}?`)).at(-1)!.body;
  assert.deepEqual([patch().start, patch().end], [{ date: "2026-12-10" }, { date: "2026-12-11" }]);
  // And back: the occurrence is now all-day in the cache; give it 09:00 a day later.
  g.events.set(s.master, { ...g.events.get(s.master)!, start: { date: "2026-12-10" }, end: { date: "2026-12-11" } });
  await x.db.update(x.schema.calendarEvents).set({ isAllDay: true, startDate: "2026-12-17", endDate: "2026-12-18" }).where(eq(x.schema.calendarEvents.id, s.ref.eventId));
  await x.ev.updateEvent(me.user, s.ref, { when: { allDay: false, start: "2026-12-18T09:00:00+05:30", end: "2026-12-18T09:45:00+05:30" } }, "all", undefined, g.deps);
  assert.deepEqual([patch().start.dateTime, patch().end.dateTime], ["2026-12-11T09:00:00", "2026-12-11T09:45:00"]);
});

test("a Gmail send is tried once, and a person's save never waits minutes", { skip, timeout: 60_000 }, async () => {
  const me = await person("send");
  const g = google();
  const waits: number[] = [];
  let sends = 0;
  const lost = (async (url: string | URL, init?: RequestInit) => (String(url).includes("gmail") ? (sends++, new Response("{}", { status: 503 })) : g.f(url, init))) as typeof fetch;
  const made = await x.ev.createEvent(me.user, input(me.cal), { cf: { fetch: lost, token: ready, sleep: async (ms: number) => void waits.push(ms) }, sleep: async () => {} });
  assert.equal(sends, 1, "an unanswered send may have gone out: never repeat it");
  assert.match(made.warning!, /Gmail/);
  const down = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  await assert.rejects(x.ev.deleteEvent(me.user, { calendarId: me.cal.id, eventId: made.event.id }, "this", false, { cf: { fetch: down, token: ready, sleep: async (ms: number) => void waits.push(ms) } }));
  assert.ok(waits.reduce((a, b) => a + b, 0) <= 5_000, `waited ${waits}`);
});

test("the person the local install signs in by itself has no session, and their calendar is still read every few minutes", { skip, timeout: 60_000 }, async () => {
  const auto = await person("autologin");
  await x.db.update(x.schema.googleCalendars).set({ lastSyncedAt: new Date() }).where(eq(x.schema.googleCalendars.workspaceId, ws.id));
  await x.db.update(x.schema.googleCalendars).set({ lastSyncedAt: new Date(Date.now() - 10 * 60_000) }).where(eq(x.schema.googleCalendars.id, auto.cal.id));
  const deps = { workspaceId: ws.id, token: ready, sleep: async () => {}, fetch: (async () => new Response(JSON.stringify({ items: [], nextSyncToken: "s" }))) as typeof fetch };
  const before = { on: process.env.PBS_DEV_AUTOLOGIN, email: process.env.PBS_DEV_USER_EMAIL };
  try {
    process.env.PBS_DEV_AUTOLOGIN = "0";
    process.env.PBS_DEV_USER_EMAIL = auto.user.email;
    assert.equal(await x.sync.pollCalendars(deps), 0, "nobody seen: once a day");
    process.env.PBS_DEV_AUTOLOGIN = "1";
    assert.equal(await x.sync.pollCalendars(deps), 1);
  } finally {
    for (const [k, v] of [["PBS_DEV_AUTOLOGIN", before.on], ["PBS_DEV_USER_EMAIL", before.email]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("one calendar waiting out a backoff does not hold up the next poll", { skip, timeout: 60_000 }, async () => {
  const stuck = await person("stuck");
  await x.db.update(x.schema.googleCalendars).set({ lastSyncedAt: new Date() }).where(eq(x.schema.googleCalendars.workspaceId, ws.id));
  await x.db.update(x.schema.googleCalendars).set({ lastSyncedAt: null }).where(eq(x.schema.googleCalendars.id, stuck.cal.id));
  let calls = 0;
  const deps = { workspaceId: ws.id, token: ready, fetch: (async () => (calls++, new Response("{}", { status: 503 }))) as typeof fetch, sleep: () => new Promise<void>(() => {}) };
  void x.sync.pollCalendars(deps);
  while (!calls) await new Promise((r) => setTimeout(r, 20));
  const healthy = await person("healthy");
  const ok = { ...deps, sleep: async () => {}, fetch: (async () => new Response(JSON.stringify({ items: [], nextSyncToken: "s" }))) as typeof fetch };
  assert.equal(await x.sync.pollCalendars(ok), 1, "only the healthy one: the stuck one is still being read");
  const [c] = await x.db.select().from(x.schema.googleCalendars).where(eq(x.schema.googleCalendars.id, healthy.cal.id));
  assert.ok(c.lastSyncedAt);
});

test("the reconnect alert links to Connected apps", { skip, timeout: 60_000 }, async () => {
  const me = await person("reconnect");
  await x.db.insert(x.schema.pages).values({ workspaceId: ws.id, title: "ZZ mine", position: "a0", createdBy: me.user.id, ownerId: me.user.id });
  await x.sync.alertReconnect(me.conn);
  const [note] = await x.db.select().from(x.schema.notifications).where(eq(x.schema.notifications.userId, me.user.id));
  assert.equal((note.detail as { href?: string }).href, "/settings/connected-apps");
});

async function meeting(owner: User, title: string, heldAt: string, extra: Record<string, unknown> = {}) {
  const [p] = await x.db.insert(x.schema.pages).values({ workspaceId: ws.id, title, kind: "meeting", position: "a0", createdBy: owner.id, ownerId: owner.id }).returning();
  await x.db.insert(x.schema.meetings).values({ id: p.id, workspaceId: ws.id, mode: "online", language: "en", status: "scheduled", ownerUserId: owner.id, heldAt: new Date(heldAt), scheduledEnd: new Date(Date.parse(heldAt) + 3600_000), contextType: "personal", ...extra });
  return p.id;
}
const event = (calId: string, gid: string, start: string) => x.db.insert(x.schema.calendarEvents).values({ workspaceId: ws.id, calendarId: calId, googleEventId: gid, title: gid, startsAt: new Date(start), endsAt: new Date(Date.parse(start) + 3600_000), timeZone: "Asia/Kolkata", htmlLink: "https://x", etag: "e", googleUpdatedAt: new Date() });

test("My day keeps an event whose meeting it does not show", { skip, timeout: 60_000 }, async () => {
  const me = await person("myday");
  const other = await person("myday-other");
  await event(me.cal.id, `cancelled-${tag}`, "2026-12-21T05:00:00Z");
  await event(me.cal.id, `hidden-${tag}`, "2026-12-21T07:00:00Z");
  await meeting(me.user, "Cancelled", "2026-12-21T05:00:00Z", { externalEventId: `cancelled-${tag}`, status: "cancelled" });
  await meeting(other.user, "Not mine", "2026-12-21T07:00:00Z", { externalEventId: `hidden-${tag}` });
  const r = await x.day.getMyDay(me.user, { tableItems: async () => ({ items: [], sources: [] }) }, new Date("2026-12-21T04:00:00Z"));
  assert.deepEqual(r.today.map((i) => i.title), [`cancelled-${tag}`, `hidden-${tag}`]);
});

test("a meeting that began before the range still shows, and a held date can't be in the future", { skip, timeout: 60_000 }, async () => {
  const me = await person("range");
  const id = await meeting(me.user, "ZZ overnight", "2026-12-20T23:30:00Z", { status: "ready" });
  const r = await x.range.getCalendarRange(me.user, { from: "2026-12-21T00:00:00Z", to: "2026-12-28T00:00:00Z" }, { tableItems: async () => ({ items: [], sources: [] }) });
  assert.ok(r.items.some((i) => i.title === "ZZ overnight"));
  await assert.rejects(x.svc.updateMeetingDetails(me.user, id, { heldAt: new Date(Date.now() + 86_400_000).toISOString() }), /future/);
});

test("a demoted admin loses the editor right on a shared calendar; the owner and outside editors stay", { skip, timeout: 60_000 }, async () => {
  const owner = await person("cal-owner", "admin");
  const demoted = await person("cal-demoted", "member");
  const rule = (id: string, role: string, email: string) => ({ id, role, scope: { type: "user", value: email } });
  const acl = [rule("o", "owner", owner.user.email), rule("d", "writer", demoted.user.email), rule("e", "writer", "partner@outside.example"), rule("r", "reader", "gone@outside.example")];
  const removed: string[] = [];
  const fetchAcl = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    if (init?.method === "DELETE") return (removed.push(u.pathname.split("/").at(-1)!), new Response(null, { status: 204 }));
    return new Response(JSON.stringify({ items: acl }));
  }) as typeof fetch;
  const [row] = await x.db.insert(x.schema.calendarPushCalendars).values({ workspaceId: ws.id, name: "ZZ shared", googleId: "shared@g", ownerConnectionId: owner.conn.id, timeZone: "Asia/Kolkata", shareMode: "people", sharedWithEmails: [], createdBy: owner.user.id }).returning();
  await x.push.reconcilePushAcl(row.id, { google: { fetch: fetchAcl, token: ready, sleep: async () => {} } });
  assert.deepEqual(removed.sort(), ["d", "r"]);
});

test("free/busy, team, shared calendars and Refresh fail soon too; a new shared calendar is asked for once", { skip, timeout: 60_000 }, async () => {
  const me = await person("quick", "admin");
  const mate = await person("quick-mate");
  const fb = await import("./freebusy");
  const team = await import("./team");
  const waits: number[] = [];
  const calls: string[] = [];
  const down = { token: ready, sleep: async (ms: number) => void waits.push(ms), fetch: (async (url: string | URL, init?: RequestInit) => (calls.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`), new Response("{}", { status: 503 }))) as typeof fetch };
  const soon = async (label: string, run: () => Promise<unknown>) => {
    waits.length = 0;
    calls.length = 0;
    await run().catch(() => undefined);
    assert.ok(calls.length > 0, `${label} asked Google`);
    assert.ok(waits.every((w) => w <= 1500), `${label} waited ${waits}`);
  };
  await soon("free/busy", () => fb.getFreeBusy(me.user, [], "2026-12-21T00:00:00Z", "2026-12-22T00:00:00Z", { cf: down }));
  await soon("find a time", () => fb.findSlots(me.user, [], 30, "2026-12-21T00:00:00Z", { cf: down }));
  team.clearTeamCache();
  await soon("team", () => team.teamDay(me.user, { date: "2026-12-21", personIds: [mate.user.id], zone: "Asia/Kolkata", fresh: true }, { google: down, tableItems: async () => ({ items: [] }) }));
  await soon("refresh", () => x.range.syncNow(me.user, down));
  const [row] = await x.db.insert(x.schema.calendarPushCalendars).values({ workspaceId: ws.id, name: "ZZ quick", googleId: "quick@g", ownerConnectionId: me.conn.id, timeZone: "Asia/Kolkata", shareMode: "people", sharedWithEmails: [], createdBy: me.user.id }).returning();
  await soon("rename", () => x.push.updatePushCalendar(me.user, row.id, { name: "ZZ new" }, { google: down }));
  await soon("take over", () => x.push.takeOverPushCalendar(me.user, row.id, { google: down }));
  await soon("create", () => x.push.createPushCalendar(me.user, { name: "ZZ made", shareMode: "people", emails: [] }, { google: down }));
  assert.deepEqual(calls, ["POST /calendar/v3/calendars"], "a lost answer may already have made it");
});

test("one save mails nobody twice, and a PBS meeting's event follows its Email invitations choice", { skip, timeout: 60_000 }, async () => {
  const me = await person("choice");
  const g = google();
  const to = (raw: string) => /^To: (.*)$/m.exec(Buffer.from(raw, "base64url").toString())![1].trim().split(", ");
  const save = async (invites: boolean | undefined) => {
    const s = await series(g, me.cal, me.user);
    if (invites !== undefined) await meeting(me.user, "ZZ planned", "2026-12-10T04:30:00Z", { externalEventId: s.master, options: invites ? { emailInvites: true } : {} });
    await x.ev.updateEvent(me.user, s.ref, { guests: ["a@example.com", "c@example.com", "C@example.com"], when: { allDay: false, start: "2026-12-17T12:00:00+05:30", end: "2026-12-17T12:30:00+05:30" } }, "all", undefined, g.deps);
    return g.mails.map(to);
  };
  for (const choice of [undefined, true]) {
    const sent = await save(choice);
    assert.equal(sent.length, 2, "one invitation, one cancellation");
    const all = sent.flat();
    assert.equal(new Set(all).size, all.length, `nobody twice: ${all}`);
    assert.deepEqual(all.sort(), ["a@example.com", "b@example.com", "c@example.com"]);
  }
  assert.deepEqual(await save(false), [], "Email invitations off: nothing is sent");
});

test("a ticked Send cancellation wins over the meeting's Email invitations setting", { skip, timeout: 60_000 }, async () => {
  const me = await person("ticked");
  const run = async (tick: boolean, options: Record<string, unknown>) => {
    const g = google();
    const s = await series(g, me.cal, me.user);
    await meeting(me.user, "ZZ planned", "2026-12-10T04:30:00Z", { externalEventId: s.master, options });
    await x.ev.deleteEvent(me.user, s.ref, "all", tick, g.deps);
    return g.mails.length;
  };
  assert.equal(await run(true, {}), 1, "unset setting, box ticked");
  assert.equal(await run(true, { emailInvites: false }), 1, "setting off, box ticked");
  assert.equal(await run(false, { emailInvites: true }), 0, "box not ticked");
});

/* Calendar findings C1 to C6 (RFC 5545/5546). The mails are read back with a parser of their own. */
const cal_ = (raw: string): Comp => parseIcs(ics(raw));
const val = (raw: string, name: string) => prop(vevent(cal_(raw)), name)?.value;
const seqOf = (raw: string) => Number(val(raw, "SEQUENCE"));
const weekday = (v: string) => ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][new Date(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T00:00:00Z`).getUTCDay()];
const rrule = (raw: string) => val(raw, "RRULE")!;

test("C1: a cancellation outranks Google's current number, and a series is cancelled from its own start and rule", { skip, timeout: 60_000 }, async () => {
  const me = await person("c1");
  const g = google();
  const a = await x.ev.createEvent(me.user, input(me.cal), g.deps);
  g.editElsewhere(a.event.googleEventId, { sequence: 3 });
  g.mails.length = 0;
  await x.ev.deleteEvent(me.user, { calendarId: me.cal.id, eventId: a.event.id }, "this", true, g.deps);
  assert.equal(val(g.mails[0], "STATUS"), "CANCELLED");
  assert.equal(seqOf(g.mails[0]), 4);
  const s = await series(g, me.cal, me.user);
  g.editElsewhere(s.master, { sequence: 5 });
  await x.ev.deleteEvent(me.user, s.ref, "all", true, g.deps);
  assert.equal(seqOf(g.mails[0]), 6);
  assert.match(rrule(g.mails[0]), /BYDAY=TH/);
  assert.equal(val(g.mails[0], "DTSTART"), "20261210T100000");
});

test("C5: a guest removed and added again gets a higher number than the cancellation they got", { skip, timeout: 60_000 }, async () => {
  const me = await person("c5");
  const g = google();
  const d = await x.ev.createEvent(me.user, input(me.cal), g.deps);
  g.mails.length = 0;
  const ref = { calendarId: me.cal.id, eventId: d.event.id };
  await x.ev.updateEvent(me.user, ref, { guests: ["a@example.com"] }, "this", undefined, g.deps);
  await x.ev.updateEvent(me.user, ref, { guests: ["a@example.com", "b@example.com"] }, "this", undefined, g.deps);
  const cancel = g.mails.find((m) => val(m, "STATUS") === "CANCELLED")!;
  const again = g.mails.at(-1)!;
  assert.ok(seqOf(again) > seqOf(cancel), `${seqOf(again)} > ${seqOf(cancel)}`);
  const all = g.mails.map(seqOf);
  assert.deepEqual(all, [...all].sort((p, q) => p - q), "never goes down");
});

test("C2: moving All events to another weekday changes the rule in Google and in the mail, together", { skip, timeout: 60_000 }, async () => {
  const me = await person("c2");
  const g = google();
  const s = await series(g, me.cal, me.user);
  g.calls.length = 0;
  await x.ev.updateEvent(me.user, s.ref, { when: { allDay: false, start: "2026-12-18T10:00:00+05:30", end: "2026-12-18T10:30:00+05:30" } }, "all", undefined, g.deps);
  const patch = g.calls.find((c) => c.method === "PATCH")!.body;
  assert.deepEqual(patch.recurrence, ["RRULE:FREQ=WEEKLY;BYDAY=FR"]);
  assert.equal(patch.start.dateTime, "2026-12-11T10:00:00");
  assert.match(rrule(g.mails[0]), /BYDAY=FR/);
  assert.equal(weekday(val(g.mails[0], "DTSTART")!), "FR");

  // Several days: which ones move is a guess, so nothing changes and nobody is mailed.
  const s2 = await series(g, me.cal, me.user);
  g.editElsewhere(s2.master, { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"] });
  g.calls.length = 0;
  await assert.rejects(x.ev.updateEvent(me.user, s2.ref, { when: { allDay: false, start: "2026-12-18T10:00:00+05:30", end: "2026-12-18T10:30:00+05:30" } }, "all", undefined, g.deps), /several days/);
  assert.equal(g.calls.filter((c) => c.method === "PATCH").length + g.mails.length, 0);
});

test("C3, C4: a series kept in another zone is mailed in that zone, with its VTIMEZONE", { skip, timeout: 60_000 }, async () => {
  const me = await person("c3");
  const g = google();
  const s = await series(g, me.cal, me.user);
  g.editElsewhere(s.master, { start: { dateTime: "2026-12-08T20:00:00-05:00", timeZone: "America/New_York" }, end: { dateTime: "2026-12-08T20:30:00-05:00", timeZone: "America/New_York" }, recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"] });
  await x.ev.updateEvent(me.user, s.ref, { title: "ZZ renamed" }, "all", undefined, g.deps);
  const start = prop(vevent(cal_(g.mails[0])), "DTSTART")!;
  assert.deepEqual([start.params.TZID, start.value], ["America/New_York", "20261208T200000"]);
  assert.equal(weekday(start.value), "TU");
  const tz = cal_(g.mails[0]).children.find((c) => c.name === "VTIMEZONE")!;
  assert.equal(prop(tz, "TZID")!.value, "America/New_York");
  assert.equal(offsetFrom(tz, Date.parse("2026-12-09T01:00:00Z")), -300);
  assert.equal(offsetFrom(tz, Date.parse("2027-07-01T00:00:00Z")), -240);
});

test("an occurrence deleted earlier stays out of the series mail (EXDATE)", { skip, timeout: 60_000 }, async () => {
  const me = await person("exdate");
  const g = google();
  const s = await series(g, me.cal, me.user);
  const real = g.deps.cf.fetch;
  g.deps.cf.fetch = (async (url: string | URL, init?: RequestInit) =>
    String(url).includes("/instances?") ? new Response(JSON.stringify({ items: [{ status: "cancelled", originalStartTime: { dateTime: "2026-12-24T10:00:00+05:30" } }, { status: "confirmed" }] })) : real(url, init)) as typeof fetch;
  await x.ev.updateEvent(me.user, s.ref, { title: "ZZ renamed" }, "all", undefined, g.deps);
  const ex = prop(vevent(cal_(g.mails[0])), "EXDATE")!;
  assert.deepEqual([ex.params.TZID, ex.value], ["Asia/Kolkata", "20261224T100000"]);
});

test("C6: a second poll does not queue the calendars the first still has waiting", { skip, timeout: 60_000 }, async () => {
  const one = await person("c6a");
  const two = await person("c6b");
  const reads: string[] = [];
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const deps = { workspaceId: ws.id, token: ready, sleep: async () => {}, fetch: (async (url: string | URL) => (reads.push(String(url)), await held, new Response(JSON.stringify({ items: [], nextSyncToken: "t" })))) as typeof fetch };
  await x.db.update(x.schema.googleCalendars).set({ lastSyncedAt: new Date() }).where(eq(x.schema.googleCalendars.workspaceId, ws.id));
  for (const p of [one, two]) await x.db.update(x.schema.googleCalendars).set({ lastSyncedAt: null }).where(eq(x.schema.googleCalendars.id, p.cal.id));
  const first = x.sync.pollCalendars(deps, 1);
  while (!reads.length) await new Promise((r) => setTimeout(r, 10));
  const second = await Promise.race([x.sync.pollCalendars(deps, 1), new Promise<string>((r) => setTimeout(() => r("queued again"), 500))]);
  release();
  await first;
  assert.equal(second, 0);
});
