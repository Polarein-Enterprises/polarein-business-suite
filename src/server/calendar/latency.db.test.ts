/*
 * 7.4 T10 inbound proof (PBS-7.4.7): a change made in Google is in the cache within 5 minutes, with the webhook off (poll
 * every 3 minutes) and on (notification), and after a worker restart. Fake clock (deps.now), fake Google, no sleeping.
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/latency.db.test.ts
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

const MIN = 60_000;
test("inbound change reaches the cache within 5 minutes: poll only, with a notification, and after a worker restart", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const sync = await import("./sync");
  const tag = `zz-t10-${Date.now()}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [u] = await db.insert(schema.users).values({ workspaceId: ws.id, email: `me-${tag}@example.com`, name: "ZZ Me", role: "member" }).returning();
  await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: [] });
  await db.insert(schema.sessions).values({ id: `zz-${tag}`, email: u.email, expiresAt: new Date(Date.now() + 86_400_000) });
  const g = fakeGoogle();
  const t0 = Date.now();
  let clock = t0;
  // A "worker process": everything it knows is the database plus these deps. Restarting builds new ones.
  const worker = () => ({ workspaceId: ws.id, fetch: g.f, sleep: async () => {}, token: async () => ({ ok: true as const, token: "tok" }), now: () => new Date(clock) });
  const title = async (id: string) => (await db.select().from(schema.calendarEvents).where(and(eq(schema.calendarEvents.workspaceId, ws.id), eq(schema.calendarEvents.googleEventId, id), isNull(schema.calendarEvents.deletedAt))))[0]?.title;
  const tick = async (atMin: number, deps = worker()) => {
    clock = t0 + atMin * MIN;
    await sync.calendarSyncTick(deps);
  };
  try {
    g.put(timed("a", "ZZ standup", 1));
    g.put(timed("b", "ZZ review", 2));

    // Minute 0: person just connected: calendars listed, primary read in full.
    await tick(0);
    assert.equal(await title("a"), "ZZ standup");

    // Webhook off. Moved in Google at minute 1; the poll at minute 2 finds nothing due, the one at minute 3 picks it up (< 5 min).
    clock = t0 + 1 * MIN;
    g.put(timed("a", "ZZ standup MOVED", 3));
    await tick(2);
    assert.equal(await title("a"), "ZZ standup", "not yet: the poll interval is 3 minutes");
    await tick(3.1);
    assert.equal(await title("a"), "ZZ standup MOVED");
    assert.ok(3.1 - 1 < 5);

    // A cancelled event leaves within the same limit.
    g.put({ id: "b", status: "cancelled" });
    await tick(6.2);
    assert.equal(await title("b"), undefined);

    // Webhook on: a notification syncs at once, no waiting for the poll.
    const [cal] = await db.select().from(schema.googleCalendars).where(and(eq(schema.googleCalendars.userId, u.id), eq(schema.googleCalendars.isPrimary, true)));
    const ch = "55555555-5555-4555-8555-555555555555";
    await db.update(schema.googleCalendars).set({ watchChannelId: ch }).where(eq(schema.googleCalendars.id, cal.id));
    g.put(timed("a", "ZZ standup NOTIFIED", 3));
    clock = t0 + 7 * MIN;
    const queued: Promise<void>[] = [];
    const status = await sync.handleGoogleNotification({ workspaceId: ws.id, channelId: ch, resourceState: "exists", token: sync.watchToken(ws.id, ch) }, (id) => queued.push(sync.queueCalendarSync(id, worker())));
    assert.equal(status, 200);
    await Promise.all(queued);
    assert.equal(await title("a"), "ZZ standup NOTIFIED");

    // Worker restart: the process dies after the change; a new one with nothing in memory catches up on its first tick,
    // incrementally, from the sync token saved in the database.
    g.put(timed("a", "ZZ standup AFTER RESTART", 3));
    g.s.calls.length = 0;
    await tick(11, worker());
    assert.equal(await title("a"), "ZZ standup AFTER RESTART");
    assert.ok(g.s.calls.some((c) => c.includes("syncToken=")), "resumed from the stored token, not a full read");
    assert.ok(!g.s.calls.some((c) => c.includes("timeMin")));
  } finally {
    await db.delete(schema.sessions).where(eq(schema.sessions.email, u.email));
    await db.delete(schema.calendarEvents).where(eq(schema.calendarEvents.workspaceId, ws.id));
    await db.delete(schema.googleCalendars).where(eq(schema.googleCalendars.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  }
});
