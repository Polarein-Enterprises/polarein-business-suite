/*
 * 7.4 T13 against Postgres: Team calendar. Google is a stub fetch. Skipped without DATABASE_URL; run:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/team.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("team calendar: live as the viewer, Busy when hidden, nothing stored, limits and eligibility", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { teamDay, resolveTeam, clearTeamCache, TEAM_LIMIT } = await import("./team");
  const { requireCalendarUser } = await import("./core");
  const { workspaces, users, calendarEvents } = schema;
  const tag = `zz-t13-${Date.now()}`;
  const [ws, other] = await Promise.all([db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning(), db.insert(workspaces).values({ name: `ZZ other ${tag}` }).returning()]);
  const ids = [ws[0].id, other[0].id];
  try {
    const person = async (w: string, name: string, role: "admin" | "member" | "guest", extra: Partial<typeof users.$inferInsert> = {}) =>
      (await db.insert(users).values({ workspaceId: w, email: `${name}-${tag}@example.com`.toLowerCase(), name, role, ...extra }).returning())[0];
    const me = await person(ws[0].id, "me", "admin");
    const open = await person(ws[0].id, "open", "member");
    const hidden = await person(ws[0].id, "hidden", "member");
    const guest = await person(ws[0].id, "guest", "guest");
    const gone = await person(ws[0].id, "gone", "member", { active: false, removedAt: new Date() });
    const foreign = await person(other[0].id, "foreign", "member");
    const crowd = await Promise.all(Array.from({ length: 10 }, (_, i) => person(ws[0].id, `crowd${i}`, "member")));

    const calls: { path: string; auth: string | null }[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      calls.push({ path: u, auth: new Headers(init?.headers).get("authorization") });
      if (u.includes(`/calendars/primary/events`)) return Response.json({ items: [{ id: "m1", summary: "My standup", start: { dateTime: "2026-12-21T10:00:00+05:30" }, end: { dateTime: "2026-12-21T10:30:00+05:30" } }] });
      if (u.includes(encodeURIComponent(open.email))) return Response.json({ items: [{ id: "o1", summary: "Design review", start: { dateTime: "2026-12-21T14:00:00+05:30" }, end: { dateTime: "2026-12-21T15:00:00+05:30" } }, { id: "o2", visibility: "private", start: { dateTime: "2026-12-21T16:00:00+05:30" }, end: { dateTime: "2026-12-21T17:00:00+05:30" } }] });
      if (u.includes(encodeURIComponent(hidden.email))) return new Response("{}", { status: 404 });
      if (u.endsWith("/freeBusy")) return Response.json({ calendars: { [hidden.email]: { busy: [{ start: "2026-12-21T13:00:00+05:30", end: "2026-12-21T17:00:00+05:30" }] } } });
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    const google = { fetch: f, token: async () => ({ ok: true as const, token: "viewer-token" }) };
    const asked: string[] = [];
    const tableItems = async (u: { id: string }) => {
      asked.push(u.id);
      return { items: [{ id: "r1", kind: "table" as const, title: "Campaign brief", start: "2026-12-21", allDay: true, colour: "orange" as const, people: [open.id] }] };
    };
    const input = { date: "2026-12-21", personIds: [open.id, hidden.id], zone: "Asia/Kolkata" };

    clearTeamCache();
    const { columns } = await teamDay(me, input, { google, tableItems });
    assert.deepEqual(columns.map((c) => c.name), ["me", "open", "hidden"], "the viewer is column 1");
    assert.equal(columns[0].items[0].title, "My standup");
    // Details when Google shares them; a private untitled one is Busy.
    assert.deepEqual(columns[1].items.map((i) => [i.kind, i.title]), [["table", "Campaign brief"], ["event", "Design review"], ["busy", "Busy"]]);
    // Hidden calendar: free/busy only, a Busy block that opens nothing.
    assert.deepEqual(columns[2].items.map((i) => [i.kind, i.ref]), [["busy", { type: "busy" }]]);
    assert.equal(columns[2].items.length, 1);
    assert.ok(calls.every((c) => c.auth === "Bearer viewer-token"), "every Google call uses the viewer's token");
    assert.deepEqual(asked, [me.id], "rows come through the viewer's own access, once");
    // Nothing about anyone is stored.
    assert.equal((await db.select().from(calendarEvents).where(eq(calendarEvents.workspaceId, ws[0].id))).length, 0);

    // Kept in memory for 60 s: a second read makes no Google call.
    const n = calls.length;
    await teamDay(me, input, { google, tableItems });
    assert.equal(calls.length, n);
    await teamDay(me, { ...input, fresh: true }, { google, tableItems });
    assert.ok(calls.length > n);

    // 10 people in all is fine; the 11th is refused with a message.
    assert.equal((await resolveTeam(me, crowd.slice(0, 9).map((p) => p.id))).length, 10);
    await assert.rejects(resolveTeam(me, crowd.map((p) => p.id)), (e: unknown) => (e as Error).message === TEAM_LIMIT && (e as { code?: string }).code === "LIMIT");

    // Never guests, removed people or another workspace's people.
    for (const bad of [guest, gone, foreign]) await assert.rejects(resolveTeam(me, [bad.id]), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
    // A guest cannot use the Calendar at all.
    assert.throws(() => requireCalendarUser(guest), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
  } finally {
    await db.delete(users).where(eq(users.workspaceId, ids[0]));
    await db.delete(users).where(eq(users.workspaceId, ids[1]));
    for (const id of ids) await db.delete(workspaces).where(eq(workspaces.id, id));
  }
});
