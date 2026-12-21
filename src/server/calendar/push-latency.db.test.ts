/*
 * 7.4 T10 outbound half (PBS-7.4.7): a changed pushed row is in Google inside five minutes, driven by the real worker loop on a
 * fake clock and a fake Google, also after a worker restart and while Google is failing. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/push-latency.db.test.ts
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const events = new Map<string, Record<string, unknown>>();
let failing = false;
let clock = new Date("2026-12-21T10:00:00Z");
const advance = (ms: number) => (clock = new Date(clock.getTime() + ms));
const fake = (async (url: string | URL, init?: RequestInit) => {
  const m = /\/events(?:\/([^/?]+))?$/.exec(new URL(String(url)).pathname);
  const method = init?.method ?? "GET";
  if (failing && method !== "GET") return new Response("{}", { status: 503 });
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  if (method === "POST") events.set(String(body.id), body);
  else if (method === "PATCH") events.set(m![1], { ...events.get(m![1]), ...body });
  else if (method === "GET") return new Response(JSON.stringify({ items: [...events.values()] }), { status: 200 });
  return new Response(JSON.stringify(body), { status: 200 });
}) as typeof fetch;
const deps = () => ({ google: { fetch: fake, sleep: async () => {}, token: async () => ({ ok: true as const, token: "t" }) }, now: () => clock, pace: async () => {}, workspaceId: wsId, origin: null });

const tag = `zz-t10-${Date.now()}`;
const ids: Record<string, string> = {};
let wsId = "";

before(async () => {
  if (skip) return;
  const { db, schema: s } = await import("../db");
  const [ws] = await db.insert(s.workspaces).values({ name: `ZZ ${tag}` }).returning();
  wsId = ws.id;
  const [u] = await db.insert(s.users).values({ workspaceId: ws.id, email: `a-${tag}@example.com`, name: "a", role: "admin" }).returning();
  const [conn] = await db.insert(s.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: [] }).returning();
  const [cal] = await db.insert(s.calendarPushCalendars).values({ workspaceId: ws.id, name: "ZZ", googleId: `g-${tag}`, ownerConnectionId: conn.id, createdBy: u.id, lastReconciledAt: new Date(clock.getTime()) }).returning();
  const [table] = await db.insert(s.pages).values({ workspaceId: ws.id, ownerId: u.id, createdBy: u.id, title: "ZZ T", kind: "database", position: "a0" }).returning();
  const [due] = await db.insert(s.databaseProps).values({ databasePageId: table.id, name: "Due", type: "date", position: "a0" }).returning();
  const [row] = await db.insert(s.pages).values({ workspaceId: ws.id, ownerId: u.id, createdBy: u.id, parentId: table.id, position: "a1", title: "Deadline", props: { [due.id]: "2026-12-05" }, updatedAt: new Date(clock.getTime()) }).returning();
  const [src] = await db.insert(s.calendarSources).values({ workspaceId: ws.id, tableId: table.id, dateFieldId: due.id, name: "ZZ T", createdBy: u.id, updatedBy: u.id, pushEnabled: true, pushCalendarId: cal.id, pushStatus: "active" }).returning();
  Object.assign(ids, { due: due.id, row: row.id, src: src.id });
});
after(async () => {
  if (skip) return;
  const { db, schema: s } = await import("../db");
  await db.delete(s.calendarSources).where(eq(s.calendarSources.workspaceId, wsId));
  await db.delete(s.calendarPushCalendars).where(eq(s.calendarPushCalendars.workspaceId, wsId));
  await db.delete(s.pages).where(eq(s.pages.workspaceId, wsId));
  await db.delete(s.userConnections).where(eq(s.userConnections.workspaceId, wsId));
  await db.delete(s.users).where(eq(s.users.workspaceId, wsId));
  await db.delete(s.workspaces).where(eq(s.workspaces.id, wsId));
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const startOf = () => (events.values().next().value?.start as { date?: string } | undefined)?.date;
/** Ticks once a minute on the fake clock until Google shows `date`; returns the minutes it took. */
async function minutesUntil(loop: { tick: () => Promise<void> }, date: string, max = 10) {
  for (let m = 1; m <= max; m++) {
    advance(60_000);
    await loop.tick();
    if (startOf() === date) return m;
  }
  return Infinity;
}
async function changeDate(date: string) {
  const { db, schema: s } = await import("../db");
  await db.update(s.pages).set({ props: { [ids.due]: date }, updatedAt: new Date(clock.getTime()) }).where(eq(s.pages.id, ids.row));
}

test("outbound: a changed date is in Google within one to two minutes normally, and inside five after a restart or a Google outage", { skip, timeout: 60_000 }, async () => {
  const { createPushLoop } = await import("../../../server/calendar-push");
  const { runPushBackfill } = await import("./push");
  await runPushBackfill(ids.src, deps());
  let loop = createPushLoop(deps());
  assert.ok((await minutesUntil(loop, "2026-12-05")) <= 1);

  await changeDate("2026-12-08"); // typical case: the 20 s debounce passes inside the first minute
  assert.ok((await minutesUntil(loop, "2026-12-08")) <= 2);

  await changeDate("2026-12-09"); // worker restarted right after the change: the new loop catches up from the database
  loop = createPushLoop(deps());
  assert.ok((await minutesUntil(loop, "2026-12-09")) <= 2);

  await changeDate("2026-12-10"); // Google answers 503 for a few minutes: backoff 30 s, then the 5-minute sweep
  failing = true;
  advance(60_000);
  await loop.tick();
  failing = false;
  const m = await minutesUntil(loop, "2026-12-10");
  assert.ok(m <= 5, `took ${m} minutes`);
});
