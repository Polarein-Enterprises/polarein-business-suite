/*
 * 7.4 T1 against Postgres: the inbound sync with a fake Google (never the network, never a real sleep). Skipped without DATABASE_URL; run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/sync.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, isNull } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

type GE = Record<string, unknown> & { id: string };
/** A tiny Google Calendar: list, paged events with sync tokens, watch, stop. Never the network. */
function fakeGoogle() {
  const s = { version: 0, events: new Map<string, GE>(), log: [] as { v: number; ev: GE }[], expire: false, failPage2: false, status: 200, calls: [] as string[], stopped: [] as string[], watched: [] as Record<string, unknown>[], pageSize: 2 };
  const put = (ev: GE) => {
    s.version++;
    if (ev.status === "cancelled") s.events.delete(ev.id);
    else s.events.set(ev.id, ev);
    s.log.push({ v: s.version, ev });
  };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    s.calls.push(`${init?.method ?? "GET"} ${u.pathname}${u.search}`);
    if (s.status !== 200) return json({ error: { code: s.status } }, s.status);
    if (u.pathname.endsWith("/calendarList")) return json({ items: [{ id: "me@example.com", summary: "ZZ Me", primary: true, accessRole: "owner", timeZone: "Asia/Kolkata", backgroundColor: "#123456" }, { id: "team@example.com", summary: "ZZ Team", accessRole: "reader", timeZone: "UTC" }] });
    if (u.pathname.endsWith("/events/watch")) {
      const b = JSON.parse(String(init?.body));
      s.watched.push(b);
      return json({ id: b.id, resourceId: `res-${s.watched.length}`, expiration: String(Date.now() + 7 * 86_400_000) });
    }
    if (u.pathname.endsWith("/channels/stop")) {
      s.stopped.push(JSON.parse(String(init?.body)).id);
      return new Response(null, { status: 204 });
    }
    if (u.pathname.endsWith("/events")) {
      if (!u.pathname.includes("me%40example.com")) return json({ items: [], nextSyncToken: "v0" });
      const st = u.searchParams.get("syncToken");
      if (st && s.expire) return json({ error: { code: 410 } }, 410);
      if (st) {
        const since = Number(st.slice(1));
        const latest = new Map<string, GE>();
        for (const l of s.log) if (l.v > since) latest.set(l.ev.id, l.ev);
        return json({ items: [...latest.values()], nextSyncToken: `v${s.version}` });
      }
      const all = [...s.events.values()];
      const at = Number(u.searchParams.get("pageToken") ?? 0);
      if (at > 0 && s.failPage2) {
        s.failPage2 = false;
        return json({ error: { code: 500 } }, 400); // a hard failure on page 2 (400 is not retried)
      }
      const slice = all.slice(at, at + s.pageSize);
      const more = at + s.pageSize < all.length;
      return json({ items: slice, ...(more ? { nextPageToken: String(at + s.pageSize) } : { nextSyncToken: `v${s.version}` }) });
    }
    return json({}, 404);
  }) as typeof fetch;
  return { s, put, f };
}
const iso = (days: number, h = 10) => new Date(Date.UTC(2026, 11, 21 + days, h)).toISOString();
const timed = (id: string, title: string, days: number, extra: Record<string, unknown> = {}): GE => ({ id, summary: title, etag: `"${title}"`, htmlLink: `https://calendar.example/${id}`, updated: "2026-12-20T10:00:00Z", start: { dateTime: iso(days), timeZone: "Asia/Kolkata" }, end: { dateTime: iso(days, 11) }, ...extra });

async function setup() {
  const { db, schema } = await import("../db");
  const sync = await import("./sync");
  const tag = `zz-t1-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [u] = await db.insert(schema.users).values({ workspaceId: ws.id, email: `me-${tag}@example.com`, name: "ZZ Me", role: "member" }).returning();
  const [conn] = await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: [] }).returning();
  const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: u.id, createdBy: u.id, title: "ZZ page", position: "a0" }).returning();
  const g = fakeGoogle();
  const deps = { workspaceId: ws.id, fetch: g.f, sleep: async () => {}, token: async () => ({ ok: true as const, token: "tok" }) };
  const cleanup = async () => {
    await db.delete(schema.notifications).where(eq(schema.notifications.workspaceId, ws.id));
    await db.delete(schema.pages).where(eq(schema.pages.workspaceId, ws.id));
    await db.delete(schema.calendarEvents).where(eq(schema.calendarEvents.workspaceId, ws.id));
    await db.delete(schema.googleCalendars).where(eq(schema.googleCalendars.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  };
  return { db, schema, sync, ws, u, conn, page, g, deps, cleanup };
}
const rows = async (t: Awaited<ReturnType<typeof setup>>) => {
  const { calendarEvents: ce } = t.schema;
  return (await t.db.select().from(ce).where(eq(ce.workspaceId, t.ws.id)).orderBy(ce.googleEventId)).map(({ id, createdAt, updatedAt, calendarId, ...rest }) => rest);
};
const primary = async (t: Awaited<ReturnType<typeof setup>>) => (await t.db.select().from(t.schema.googleCalendars).where(and(eq(t.schema.googleCalendars.userId, t.u.id), eq(t.schema.googleCalendars.isPrimary, true))))[0];

test("calendar list: primary shown on first run only; full sync twice leaves identical rows; paging", { skip, timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    for (let i = 0; i < 5; i++) t.g.put(timed(`e${i}`, `ZZ ev ${i}`, i));
    t.g.put({ id: "ad", summary: "ZZ all day", etag: '"ad"', htmlLink: "https://x/ad", updated: "2026-12-20T10:00:00Z", start: { date: "2026-12-30" }, end: { date: "2026-12-31" } });
    const l = await t.sync.syncCalendarList(t.u.id, t.deps);
    assert.equal(l.calendars, 2);
    const all = await t.db.select().from(t.schema.googleCalendars).where(eq(t.schema.googleCalendars.userId, t.u.id));
    assert.deepEqual(all.filter((c) => c.isShown).map((c) => c.googleId), ["me@example.com"]);
    assert.equal(all.find((c) => c.googleId === "team@example.com")?.accessRole, "reader");
    assert.deepEqual(l.needFirstSync, [all.find((c) => c.isShown)!.id]);

    const cal = await primary(t);
    const a = await t.sync.syncCalendarEvents(cal.id, {}, t.deps);
    assert.deepEqual([a.status, a.mode, a.events], ["synced", "full", 6]);
    const first = await rows(t);
    assert.equal(first.length, 6);
    assert.ok(t.g.s.calls.filter((c) => c.includes("/events?")).length >= 3, "followed every page");
    await t.sync.syncCalendarEvents(cal.id, { full: true }, t.deps);
    assert.deepEqual(await rows(t), first);
    // A second list call keeps the person's choice: hiding the primary stays hidden.
    await t.db.update(t.schema.googleCalendars).set({ isShown: false }).where(eq(t.schema.googleCalendars.id, cal.id));
    await t.sync.syncCalendarList(t.u.id, t.deps);
    assert.equal((await primary(t)).isShown, false);
  } finally {
    await t.cleanup();
  }
});

test("incremental changes, cancelled events, and a 410 falls back to a full sync without an error", { skip, timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    t.g.put(timed("a", "ZZ a", 1));
    t.g.put(timed("b", "ZZ b", 2));
    await t.sync.syncCalendarList(t.u.id, t.deps);
    const cal = await primary(t);
    await t.sync.syncCalendarEvents(cal.id, {}, t.deps);
    assert.ok((await primary(t)).syncToken);

    t.g.put(timed("a", "ZZ a moved", 3));
    t.g.put({ id: "b", status: "cancelled" });
    const inc = await t.sync.syncCalendarEvents(cal.id, {}, t.deps);
    assert.equal(inc.mode, "incremental");
    const { calendarEvents: ce } = t.schema;
    const a = (await t.db.select().from(ce).where(and(eq(ce.workspaceId, t.ws.id), eq(ce.googleEventId, "a"))))[0];
    assert.equal(a.title, "ZZ a moved");
    const b = (await t.db.select().from(ce).where(and(eq(ce.workspaceId, t.ws.id), eq(ce.googleEventId, "b"))))[0];
    assert.ok(b.deletedAt, "cancelled event is soft-deleted");

    // Token too old: 410, then a full sync that also sweeps events Google no longer returns. No error recorded.
    t.g.s.expire = true;
    t.g.s.events.delete("a"); // gone in Google without a cancelled message
    const full = await t.sync.syncCalendarEvents(cal.id, {}, t.deps).then((r) => r, (e) => e);
    // the fake keeps answering 410 for any token; the full sync after it carries no token, so it succeeds
    assert.equal(full.status, "synced");
    assert.equal(full.mode, "full");
    const after = await primary(t);
    assert.equal(after.syncState, "ok");
    assert.equal(after.syncError, null);
    const live = await t.db.select().from(ce).where(and(eq(ce.workspaceId, t.ws.id), isNull(ce.deletedAt)));
    assert.equal(live.length, 0);
  } finally {
    await t.cleanup();
  }
});

test("a crash between pages skips nothing: the token is saved only with the last page", { skip, timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    for (let i = 0; i < 5; i++) t.g.put(timed(`p${i}`, `ZZ p ${i}`, i));
    await t.sync.syncCalendarList(t.u.id, t.deps);
    const cal = await primary(t);
    t.g.s.failPage2 = true;
    const bad = await t.sync.syncCalendarEvents(cal.id, {}, t.deps);
    assert.equal(bad.status, "error");
    const mid = await primary(t);
    assert.equal(mid.syncToken, null, "no token after a partial read");
    assert.equal(mid.syncState, "error");
    assert.equal((await rows(t)).length, 2, "page 1 was saved on its own");
    const ok = await t.sync.syncCalendarEvents(cal.id, {}, t.deps);
    assert.equal(ok.status, "synced");
    assert.equal((await rows(t)).length, 5);
    assert.ok((await primary(t)).syncToken);
  } finally {
    await t.cleanup();
  }
});

test("notification route logic: wrong token 401, other workspace 401, sync hello ignored, ten notifications queue one sync", { skip, timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    t.g.put(timed("a", "ZZ a", 1));
    await t.sync.syncCalendarList(t.u.id, t.deps);
    const cal = await primary(t);
    const ch = "11111111-1111-4111-8111-111111111111";
    await t.db.update(t.schema.googleCalendars).set({ watchChannelId: ch, watchResourceId: "r1" }).where(eq(t.schema.googleCalendars.id, cal.id));
    const ran: string[] = [];
    const run = (id: string) => ran.push(id);
    const good = t.sync.watchToken(t.ws.id, ch);
    const h = (over: Partial<{ workspaceId: string; channelId: string | null; resourceState: string | null; token: string | null }>) => t.sync.handleGoogleNotification({ workspaceId: t.ws.id, channelId: ch, resourceState: "exists", token: good, ...over }, run);
    assert.equal(await h({ token: "nope" }), 401);
    assert.equal(await h({ token: null }), 401);
    assert.equal(await h({ channelId: null }), 401);
    const other = "22222222-2222-4222-8222-222222222222";
    assert.equal(await h({ workspaceId: other }), 401, "a token is bound to its workspace");
    assert.equal(await h({ workspaceId: other, token: t.sync.watchToken(other, ch) }), 401, "valid token, but the channel belongs to another workspace");
    assert.deepEqual(ran, []);
    assert.equal(await h({ resourceState: "sync" }), 200);
    assert.deepEqual(ran, []);
    assert.equal(await h({}), 200);
    assert.deepEqual(ran, [cal.id]);
    // A renewed-away channel with a valid token is answered 200 and ignored.
    const old = "33333333-3333-4333-8333-333333333333";
    assert.equal(await t.sync.handleGoogleNotification({ workspaceId: t.ws.id, channelId: old, resourceState: "exists", token: t.sync.watchToken(t.ws.id, old) }, run), 200);
    assert.equal(ran.length, 1);

    // Ten notifications in a second: one running sync and one follow-up, not ten.
    t.g.s.calls.length = 0;
    await Promise.all(Array.from({ length: 10 }, () => t.sync.queueCalendarSync(cal.id, t.deps)));
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(t.g.s.calls.filter((c) => c.includes("/events?")).length <= 4);
  } finally {
    await t.cleanup();
  }
});

test("watches: start with an HMAC token and the workspace address, renew stops the old channel, hidden calendars are stopped", { skip, timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    await t.sync.syncCalendarList(t.u.id, t.deps);
    const cal = await primary(t);
    const env = { CALENDAR_WEBHOOK_URL: "https://pbs.example.com/api/google/calendar/notify" };
    assert.equal(await t.sync.startCalendarWatch(cal.id, t.deps, {}), false, "no webhook address means polling only");
    assert.equal(await t.sync.startCalendarWatch(cal.id, t.deps, env), true);
    const w = t.g.s.watched[0] as { id: string; address: string; token: string };
    assert.equal(w.address, `https://pbs.example.com/api/google/calendar/notify/${t.ws.id}`);
    assert.ok(t.sync.verifyWatchToken(t.ws.id, w.id, w.token));
    const first = await primary(t);
    assert.equal(first.watchChannelId, w.id);

    await t.db.update(t.schema.googleCalendars).set({ watchExpiresAt: new Date(Date.now() + 3_600_000) }).where(eq(t.schema.googleCalendars.id, cal.id));
    await t.sync.renewCalendarWatches(t.deps, env);
    const renewed = await primary(t);
    assert.notEqual(renewed.watchChannelId, w.id);
    assert.deepEqual(t.g.s.stopped, [w.id]);

    await t.db.update(t.schema.googleCalendars).set({ isShown: false }).where(eq(t.schema.googleCalendars.id, cal.id));
    await t.sync.renewCalendarWatches(t.deps, env);
    assert.equal((await primary(t)).watchChannelId, null);
    assert.equal(t.g.s.stopped.length, 2);
  } finally {
    await t.cleanup();
  }
});

test("revoked access: Reconnect state, cache kept, exactly one inbox alert however many syncs fail", { skip, timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    t.g.put(timed("a", "ZZ a", 1));
    await t.sync.syncCalendarList(t.u.id, t.deps);
    const cal = await primary(t);
    await t.sync.syncCalendarEvents(cal.id, {}, t.deps);
    // Google now says 401: calendarFetch marks the connection expired and throws GoogleReconnect.
    t.g.s.status = 401;
    const deps = { ...t.deps, token: undefined };
    // use real calendarFetch token path replaced by a stub token, so only the 401 handling is exercised
    const withTok = { ...deps, token: async () => ({ ok: true as const, token: "tok" }) };
    for (let i = 0; i < 3; i++) {
      const r = await t.sync.syncCalendarEvents(cal.id, {}, withTok);
      assert.ok(["error", "skipped"].includes(r.status));
    }
    await t.sync.sweepCalendarAccess(t.deps);
    await t.sync.sweepCalendarAccess(t.deps);
    const [c] = await t.db.select().from(t.schema.userConnections).where(eq(t.schema.userConnections.id, t.conn.id));
    assert.equal(c.status, "expired");
    const alerts = await t.db.select().from(t.schema.notifications).where(eq(t.schema.notifications.userId, t.u.id));
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].sourceId, /^calendar-reconnect:/);
    assert.equal((await primary(t)).syncState, "error");
    assert.equal((await rows(t)).length, 1, "cached events stay, greyed on the page");
  } finally {
    await t.cleanup();
  }
});

test("removal sweep: removed person and revoked connection lose their cache; purge keeps recent deletions; window roll spreads full syncs", { skip, timeout: 60_000 }, async () => {
  const t = await setup();
  try {
    t.g.put(timed("a", "ZZ a", 1));
    await t.sync.syncCalendarList(t.u.id, t.deps);
    const cal = await primary(t);
    await t.sync.syncCalendarEvents(cal.id, {}, t.deps);
    const { calendarEvents: ce, googleCalendars: gcs } = t.schema;

    // purge: 8-day-old deletion goes, 2-day-old stays
    const [ev] = await t.db.select().from(ce).where(eq(ce.workspaceId, t.ws.id));
    const base = { ...ev, id: undefined };
    const mk = (id: string, ageDays: number) => t.db.insert(ce).values({ ...base, googleEventId: id, deletedAt: new Date(Date.now() - ageDays * 86_400_000) } as never);
    await mk("old", 8);
    await mk("recent", 2);
    assert.equal(await t.sync.purgeCalendarCache(), 1);
    assert.deepEqual((await rows(t)).map((r) => r.googleEventId).sort(), ["a", "recent"]);

    // roll: one full sync per shown calendar, with a pause between them
    const sleeps: number[] = [];
    t.g.s.calls.length = 0;
    assert.equal(await t.sync.rollSyncWindow({ ...t.deps, sleep: async (ms) => void sleeps.push(ms) }, 3600_000), 1);
    assert.ok(t.g.s.calls.some((c) => c.includes("timeMin")), "full sync");
    assert.equal(t.sync.rollKey(new Date("2026-12-27T03:10:00Z")), "2026-12-27");
    assert.equal(t.sync.rollKey(new Date("2026-12-28T03:10:00Z")), null);

    // revoked connection: cache deleted, watch stopped
    await t.db.update(gcs).set({ watchChannelId: "44444444-4444-4444-8444-444444444444", watchResourceId: "r" }).where(eq(gcs.id, cal.id));
    await t.db.update(t.schema.userConnections).set({ status: "revoked" }).where(eq(t.schema.userConnections.id, t.conn.id));
    await t.sync.sweepCalendarAccess(t.deps);
    assert.equal((await t.db.select().from(gcs).where(eq(gcs.userId, t.u.id))).length, 0);
    assert.equal((await rows(t)).length, 0);
    assert.deepEqual(t.g.s.stopped, []); // the connection is revoked: nothing to call Google with
  } finally {
    await t.cleanup();
  }
  const t2 = await setup();
  try {
    t2.g.put(timed("a", "ZZ a", 1));
    await t2.sync.syncCalendarList(t2.u.id, t2.deps);
    await t2.sync.syncCalendarEvents((await primary(t2)).id, {}, t2.deps);
    await t2.db.update(t2.schema.users).set({ active: false, removedAt: new Date() }).where(eq(t2.schema.users.id, t2.u.id));
    await t2.sync.sweepCalendarAccess(t2.deps);
    assert.equal((await t2.db.select().from(t2.schema.googleCalendars).where(eq(t2.schema.googleCalendars.userId, t2.u.id))).length, 0);
  } finally {
    await t2.cleanup();
  }
});
