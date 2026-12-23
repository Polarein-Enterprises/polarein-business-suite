/*
 * 7.4 T9 against Postgres: pushing table dates to a shared Google calendar (PBS-7.4.5, 7.4.6). Google is a stateful fake;
 * the clock is fake. Skipped without DATABASE_URL; run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/push.db.test.ts
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { and, eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
type Ev = Record<string, unknown>;

const g = { events: new Map<string, Ev>(), log: [] as string[], mode: "ok" as "ok" | "timeout-after-write" | "calendar-404", bodies: [] as Ev[] };
let clock = new Date("2026-12-21T10:00:00Z");
const advance = (ms: number) => (clock = new Date(clock.getTime() + ms));

/** A tiny Google Calendar: insert (409 on a taken id), patch, delete, list. */
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const u = new URL(String(url));
  const m = /\/calendars\/([^/]+)\/events(?:\/([^/?]+))?$/.exec(u.pathname);
  const method = init?.method ?? "GET";
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (!m) return json({}, 200);
  const [, cal, eid] = m;
  g.log.push(`${method} ${eid ?? "list"}`);
  if (g.mode === "calendar-404" && method !== "GET") return json({ error: { message: "Not Found" } }, 404);
  const body = init?.body ? (JSON.parse(String(init.body)) as Ev) : {};
  if (method !== "GET" && method !== "DELETE") g.bodies.push(body);
  const key = (id: string) => `${cal}/${id}`;
  if (method === "GET") return json({ items: [...g.events].filter(([k]) => k.startsWith(`${cal}/`)).map(([, v]) => v) });
  if (method === "POST") {
    if (g.events.has(key(String(body.id)))) return json({ error: { message: "exists" } }, 409);
    g.events.set(key(String(body.id)), body);
    if (g.mode === "timeout-after-write") throw new Error("network down after write");
    return json(body);
  }
  if (method === "PATCH") {
    if (!g.events.has(key(eid!))) return json({ error: {} }, 404);
    const merged = { ...g.events.get(key(eid!)), ...body };
    for (const k of Object.keys(merged)) if (merged[k] === null) delete merged[k];
    g.events.set(key(eid!), merged);
    return json(body);
  }
  if (method === "DELETE") {
    if (!g.events.delete(key(eid!))) return json({}, 404);
    return new Response(null, { status: 204 });
  }
  return json({}, 400);
}) as typeof fetch;

const deps = () => ({ google: { fetch: fakeFetch, sleep: async () => {}, token: async () => ({ ok: true as const, token: "t" }) }, now: () => clock, pace: async () => {}, workspaceId: ws?.id, origin: "https://pbs.example.com" });

let ws: { id: string };
const ids: Record<string, string> = {};
const tag = `zz-t9-${Date.now()}`;

before(async () => {
  if (skip) return;
  const { db, schema } = await import("../db");
  const { workspaces, users, userConnections, pages, databaseProps, calendarPushCalendars, calendarSources } = schema;
  [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (n: string, role: "admin" | "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${n}-${tag}@example.com`, name: n, role }).returning())[0];
  const admin = await person("admin", "admin");
  const member = await person("member", "member");
  ids.admin = admin.id;
  ids.member = member.id;
  const [conn] = await db.insert(userConnections).values({ workspaceId: ws.id, userId: admin.id, provider: "google", accountEmail: admin.email, scopes: [] }).returning();
  ids.conn = conn.id;
  const [cal] = await db.insert(calendarPushCalendars).values({ workspaceId: ws.id, name: "ZZ deadlines", googleId: `gcal-${tag}`, ownerConnectionId: conn.id, createdBy: admin.id }).returning();
  ids.cal = cal.id;
  const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: admin.id, createdBy: admin.id, title: "ZZ Campaigns", kind: "database", position: "a0" }).returning();
  ids.table = table.id;
  const [due] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Due", type: "date", position: "a0" }).returning();
  ids.due = due.id;
  const row = async (title: string, value: string | null) => (await db.insert(pages).values({ workspaceId: ws.id, ownerId: admin.id, createdBy: admin.id, parentId: table.id, position: "a1", title, props: value ? { [due.id]: value } : {} }).returning())[0].id;
  ids.r1 = await row("Homepage banner", "2026-12-05");
  ids.r2 = await row("Launch week", "2026-12-05/2026-12-07");
  ids.r3 = await row("No date yet", null);
  const [src] = await db.insert(calendarSources).values({ workspaceId: ws.id, tableId: table.id, dateFieldId: due.id, name: "ZZ Campaigns", createdBy: admin.id, updatedBy: admin.id }).returning();
  ids.src = src.id;
});

after(async () => {
  if (skip) return;
  const { db, schema } = await import("../db");
  const s = schema;
  await db.delete(s.notifications).where(eq(s.notifications.workspaceId, ws.id));
  await db.delete(s.calendarSources).where(eq(s.calendarSources.workspaceId, ws.id));
  await db.delete(s.calendarPushCalendars).where(eq(s.calendarPushCalendars.workspaceId, ws.id));
  await db.delete(s.pages).where(eq(s.pages.workspaceId, ws.id));
  await db.delete(s.userConnections).where(eq(s.userConnections.workspaceId, ws.id));
  await db.delete(s.users).where(eq(s.users.workspaceId, ws.id));
  await db.delete(s.workspaces).where(eq(s.workspaces.id, ws.id));
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const itemOf = async (rowId: string) => {
  const { db, schema } = await import("../db");
  return (await db.select().from(schema.calendarPushItems).where(and(eq(schema.calendarPushItems.sourceId, ids.src), eq(schema.calendarPushItems.rowId, rowId))))[0];
};

test("a Member cannot pick a calendar outside the Admin's list; no push without a live calendar", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { applySourcePush, PushError } = await import("./push");
  const [src] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
  // another workspace's push calendar
  const [other] = await db.insert(schema.workspaces).values({ name: `ZZ other ${tag}` }).returning();
  const [ou] = await db.insert(schema.users).values({ workspaceId: other.id, email: `o-${tag}@example.com`, name: "o", role: "admin" }).returning();
  const [foreign] = await db.insert(schema.calendarPushCalendars).values({ workspaceId: other.id, name: "Foreign", googleId: `f-${tag}`, createdBy: ou.id }).returning();
  try {
    await assert.rejects(applySourcePush(src, { pushEnabled: true, pushCalendarId: foreign.id }, ids.member, deps()), PushError);
    await assert.rejects(applySourcePush(src, { pushEnabled: true, pushCalendarId: "00000000-0000-4000-8000-000000000000" }, ids.member, deps()), PushError);
    const [after] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
    assert.equal(after.pushEnabled, false);
  } finally {
    await db.delete(schema.calendarPushCalendars).where(eq(schema.calendarPushCalendars.workspaceId, other.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, other.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, other.id));
  }
});

test("start pushing: backfill, all-day and range events, no guests ever, undated rows skipped", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { applySourcePush, drainPushQueue, getPushPreview } = await import("./push");
  const { pushEventId } = await import("../../lib/calendar/push-payload");
  const [src] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
  const preview = await getPushPreview(src, { pushCalendarId: ids.cal, titleMode: "table_and_row" }, deps());
  assert.equal(preview.count, 2);
  assert.deepEqual(preview.samples.map((s) => s.title).sort(), ["ZZ Campaigns: Homepage banner", "ZZ Campaigns: Launch week"]);

  const r = await applySourcePush(src, { pushEnabled: true, pushCalendarId: ids.cal }, ids.member, deps());
  assert.equal(r.queued, 2);
  const out = await drainPushQueue({ fresh: true }, deps());
  assert.equal(out.handled, 2);
  assert.equal(g.events.size, 2);
  const e1 = g.events.get(`gcal-${tag}/${pushEventId(ids.src, ids.r1)}`)!;
  const e2 = g.events.get(`gcal-${tag}/${pushEventId(ids.src, ids.r2)}`)!;
  assert.deepEqual(e1.start, { date: "2026-12-05" });
  assert.deepEqual(e1.end, { date: "2026-12-06" });
  assert.deepEqual(e2.end, { date: "2026-12-08" }); // 5 to 7 Dec is three days
  for (const b of g.bodies) {
    assert.equal("attendees" in b, false);
    assert.deepEqual(b.reminders, { useDefault: false });
  }
  assert.equal((await itemOf(ids.r3)), undefined);
  const [after] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
  assert.equal(after.pushStatus, "active");
});

test("a changed date reaches Google after one pick-up and drain, and an unchanged row is skipped", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { pickUpChanges, drainPushQueue } = await import("./push");
  const { pushEventId } = await import("../../lib/calendar/push-payload");
  const since = new Date(clock.getTime());
  advance(1000);
  await db.update(schema.pages).set({ props: { [ids.due]: "2026-12-09" }, updatedAt: new Date(clock.getTime()) }).where(eq(schema.pages.id, ids.r1));
  advance(30_000); // past the 20-second debounce
  const p = await pickUpChanges(since, deps());
  assert.equal(p.queued, 1);
  await drainPushQueue({ fresh: true }, deps());
  assert.deepEqual(g.events.get(`gcal-${tag}/${pushEventId(ids.src, ids.r1)}`)!.start, { date: "2026-12-09" });
  // same payload again: skipped, no Google call
  await db.update(schema.calendarPushItems).set({ status: "pending" }).where(eq(schema.calendarPushItems.rowId, ids.r1));
  g.log.length = 0;
  await drainPushQueue({}, deps());
  assert.deepEqual(g.log, []);
});

test("worker killed after Google wrote: the sweep leaves one event, no duplicate, no gap", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { pickUpChanges, drainPushQueue, sweepPushQueue } = await import("./push");
  const { pushEventId } = await import("../../lib/calendar/push-payload");
  const since = new Date(clock.getTime());
  advance(1000);
  const [row] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: ids.admin, createdBy: ids.admin, parentId: ids.table, position: "a2", title: "Crash row", props: { [ids.due]: "2026-12-11" }, updatedAt: new Date(clock.getTime()) }).returning();
  advance(30_000);
  await pickUpChanges(since, deps());
  g.mode = "timeout-after-write";
  await drainPushQueue({ fresh: true }, deps());
  g.mode = "ok";
  const eid = pushEventId(ids.src, row.id);
  assert.equal(g.events.has(`gcal-${tag}/${eid}`), true); // Google has it, we never heard back
  let item = await itemOf(row.id);
  assert.equal(item.status, "pending");
  assert.equal(item.attempts, 1);
  assert.ok(item.nextAttemptAt && item.nextAttemptAt > clock); // backoff 30 s
  await sweepPushQueue(deps());
  assert.equal(g.events.has(`gcal-${tag}/${eid}`), true);
  assert.equal((await itemOf(row.id)).status, "pending"); // not due yet
  advance(31_000);
  await sweepPushQueue(deps()); // insert → 409 → patch
  item = await itemOf(row.id);
  assert.equal(item.status, "synced");
  assert.equal([...g.events.keys()].filter((k) => k.endsWith(eid)).length, 1);
  assert.equal(g.events.size, 3);
});

test("title mode Busy only replaces every title and drops the description", { skip, timeout: 60_000 }, async () => {
  const { applySourcePush, drainPushQueue } = await import("./push");
  const { db, schema } = await import("../db");
  const [src] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
  await applySourcePush(src, { pushEnabled: true, pushTitleMode: "busy_only" }, ids.member, deps());
  await drainPushQueue({}, deps());
  for (const e of g.events.values()) {
    assert.equal(e.summary, "Busy");
    assert.equal("description" in e, false);
  }
  await applySourcePush({ ...src, pushEnabled: true, pushTitleMode: "busy_only" }, { pushEnabled: true, pushTitleMode: "table_and_row" }, ids.member, deps());
  await drainPushQueue({}, deps());
});

test("an event deleted in Google comes back at the nightly check; an orphan is removed; someone else's event is left alone", { skip, timeout: 60_000 }, async () => {
  const { reconcilePushCalendar } = await import("./push");
  const { pushEventId } = await import("../../lib/calendar/push-payload");
  const key = `gcal-${tag}/${pushEventId(ids.src, ids.r2)}`;
  g.events.delete(key);
  g.events.set(`gcal-${tag}/orphan1`, { id: "orphan1", summary: "old", extendedProperties: { private: { polareinRowId: "gone" } } });
  g.events.set(`gcal-${tag}/mine`, { id: "mine", summary: "Lunch" });
  const r = await reconcilePushCalendar(ids.cal, deps());
  assert.equal(r.missing, 1);
  assert.equal(r.removed, 1);
  assert.equal(g.events.has(key), true);
  assert.equal(g.events.has(`gcal-${tag}/orphan1`), false);
  assert.equal(g.events.has(`gcal-${tag}/mine`), true);
  g.events.delete(`gcal-${tag}/mine`);
  // a hand edit in Google is overwritten
  const k1 = `gcal-${tag}/${pushEventId(ids.src, ids.r1)}`;
  g.events.set(k1, { ...g.events.get(k1)!, summary: "Edited in Google" });
  const r2 = await reconcilePushCalendar(ids.cal, deps());
  assert.equal(r2.fixed, 1);
  assert.equal(g.events.get(k1)!.summary, "ZZ Campaigns: Homepage banner");
});

test("a row moved to Trash loses its event; 404 on delete is fine; stopping removes every event", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { pickUpChanges, drainPushQueue, applySourcePush } = await import("./push");
  const { pushEventId } = await import("../../lib/calendar/push-payload");
  const since = new Date(clock.getTime());
  advance(1000);
  await db.update(schema.pages).set({ deletedAt: new Date(clock.getTime()), updatedAt: new Date(clock.getTime()) }).where(eq(schema.pages.id, ids.r2));
  advance(30_000);
  g.events.delete(`gcal-${tag}/${pushEventId(ids.src, ids.r2)}`); // already gone in Google
  await pickUpChanges(since, deps());
  await drainPushQueue({}, deps());
  assert.equal((await itemOf(ids.r2)).status, "removed");

  const [src] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
  await applySourcePush({ ...src, pushEnabled: true }, { pushEnabled: false }, ids.member, deps());
  await drainPushQueue({}, deps());
  assert.equal(g.events.size, 0);
  const [off] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
  assert.equal(off.pushStatus, "off");
});

test("events don't outlive their rows: a row deleted for ever, a table in Trash (back on restore), a table deleted for ever", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const P = await import("./push");
  const [table] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: ids.admin, createdBy: ids.admin, title: "ZZ Gone", kind: "database", position: "a1" }).returning();
  const [due] = await db.insert(schema.databaseProps).values({ databasePageId: table.id, name: "Due", type: "date", position: "a0" }).returning();
  const row = async (title: string) => (await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: ids.admin, createdBy: ids.admin, parentId: table.id, position: "a1", title, props: { [due.id]: "2026-12-09" } }).returning())[0].id;
  const [one, two] = [await row("ZZ one"), await row("ZZ two")];
  const [source] = await db.insert(schema.calendarSources).values({ workspaceId: ws.id, tableId: table.id, dateFieldId: due.id, name: "ZZ Gone", createdBy: ids.admin, updatedBy: ids.admin }).returning();
  const has = (rowId: string) => [...g.events.values()].some((e) => (e.extendedProperties as { private?: { polareinRowId?: string } }).private?.polareinRowId === rowId);
  let since = new Date(clock.getTime() - 60_000);
  const tick = async () => {
    advance(61_000);
    since = (await P.pickUpChanges(since, deps())).next;
    await P.drainPushQueue({}, deps());
  };
  await P.applySourcePush(source, { pushEnabled: true, pushCalendarId: ids.cal }, ids.admin, deps());
  await P.drainPushQueue({}, deps());
  assert.ok(has(one) && has(two));

  await db.delete(schema.pages).where(eq(schema.pages.id, one)); // for ever, before the next pick-up
  await tick();
  assert.ok(!has(one) && has(two));

  await db.update(schema.pages).set({ deletedAt: new Date(clock) }).where(eq(schema.pages.id, table.id));
  await tick();
  await tick();
  assert.ok(!has(two), "Trash removes the events");
  const off = (await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, source.id)))[0];
  assert.deepEqual([off.pushStatus, off.pushStatusReason], ["paused", "The table is in Trash"]);

  await db.update(schema.pages).set({ deletedAt: null }).where(eq(schema.pages.id, table.id));
  await tick();
  assert.ok(has(two), "restoring puts them back");
  assert.equal((await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, source.id)))[0].pushStatus, "active");

  await db.delete(schema.pages).where(eq(schema.pages.parentId, table.id));
  await db.delete(schema.pages).where(eq(schema.pages.id, table.id));
  await tick();
  assert.ok(!has(two));
  await db.delete(schema.calendarSources).where(eq(schema.calendarSources.id, source.id));
});

test("owner lost: the calendar and its sources pause and Admins get one alert a day; calendar deleted in Google is missing_in_google", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { applySourcePush, drainPushQueue } = await import("./push");
  const [src] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
  await applySourcePush(src, { pushEnabled: true, pushCalendarId: ids.cal }, ids.member, deps());
  g.mode = "calendar-404";
  await drainPushQueue({}, deps());
  g.mode = "ok";
  const [cal] = await db.select().from(schema.calendarPushCalendars).where(eq(schema.calendarPushCalendars.id, ids.cal));
  assert.equal(cal.status, "missing_in_google");
  const [paused] = await db.select().from(schema.calendarSources).where(eq(schema.calendarSources.id, ids.src));
  assert.equal(paused.pushStatus, "paused");
  const alerts = () => db.select().from(schema.notifications).where(and(eq(schema.notifications.workspaceId, ws.id), eq(schema.notifications.userId, ids.admin)));
  assert.equal((await alerts()).length, 1);
  // a second trouble on the same day does not alert again
  const { setCalendarTrouble } = await import("./push");
  await setCalendarTrouble(cal, "owner_lost", "left", deps());
  assert.equal((await alerts()).length, 1);
  advance(86_400_000);
  await db.update(schema.calendarSources).set({ pushStatus: "active" }).where(eq(schema.calendarSources.id, ids.src));
  await setCalendarTrouble(cal, "owner_lost", "left", deps());
  assert.equal((await alerts()).length, 2);
  // owner's connection expired → drain pauses with owner_lost
  await db.update(schema.calendarPushCalendars).set({ status: "active" }).where(eq(schema.calendarPushCalendars.id, ids.cal));
  await db.update(schema.userConnections).set({ status: "expired" }).where(eq(schema.userConnections.id, ids.conn));
  await db.update(schema.calendarPushItems).set({ status: "pending", nextAttemptAt: null, attempts: 0 }).where(eq(schema.calendarPushItems.sourceId, ids.src));
  await db.update(schema.calendarSources).set({ pushStatus: "active" }).where(eq(schema.calendarSources.id, ids.src));
  await drainPushQueue({}, deps());
  const [c2] = await db.select().from(schema.calendarPushCalendars).where(eq(schema.calendarPushCalendars.id, ids.cal));
  assert.equal(c2.status, "owner_lost");
});
