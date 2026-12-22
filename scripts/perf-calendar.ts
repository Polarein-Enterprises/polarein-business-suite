/*
 * 7.4 perf check (plan D13): getCalendarRange with 800 cached Google events across shown calendars plus 3 table sources, one of them a
 * 20,000-row table, in a scratch workspace "ZZ perf-…" (own users, @example.com). Timings printed, everything deleted, even on error.
 *   pnpm exec tsx --env-file=.env scripts/perf-calendar.ts
 * PRD target: 800 events + 3 sources under 500 ms.
 */
import { purgeAuditLog } from "../src/server/test-support/purge-audit";
import { eq, sql } from "drizzle-orm";
import { fixture } from "../src/server/calendar/_fixture";

const TARGET_MS = 500;
const BIG = Number(process.env.BIG ?? 20_000);
const EVENTS = 800;
const f = await fixture();
const { db, schema } = f;
const { calendarSources, userConnections, googleCalendars, pages, databaseProps } = schema;
const tag = `perf-${Date.now()}`;
await db.update(schema.workspaces).set({ name: `ZZ ${tag}` }).where(eq(schema.workspaces.id, f.ws.id));

const stats = async (fn: () => Promise<unknown>, runs = 5) => {
  await fn(); // warm-up: plan cache, props cache
  const ts: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn();
    ts.push(performance.now() - t);
  }
  ts.sort((a, b) => a - b);
  return { best: ts[0], median: ts[Math.floor(runs / 2)] };
};
const report: string[] = [];
const line = (label: string, s: { best: number; median: number }, items: number, srcs: number) => {
  const ok = s.median < TARGET_MS;
  const text = `${label.padEnd(36)} best ${s.best.toFixed(0).padStart(5)} ms  median ${s.median.toFixed(0).padStart(5)} ms  (${items} items, ${srcs} sources)  ${ok ? "under" : "OVER"} ${TARGET_MS} ms`;
  report.push(text);
  console.log(text);
};

try {
  const { getCalendarRange } = await import("../src/server/calendar/range");
  const me = f.lead;
  // Calendars: 3 shown Google calendars (and one hidden, which must draw nothing).
  const [conn] = await db.insert(userConnections).values({ workspaceId: f.ws.id, userId: me.id, provider: "google", accountEmail: me.email, scopes: ["https://www.googleapis.com/auth/calendar"] }).returning();
  const cals = await db
    .insert(googleCalendars)
    .values([0, 1, 2, 3].map((i) => ({ workspaceId: f.ws.id, userId: me.id, connectionId: conn.id, googleId: `zz${i}@g`, name: `ZZ cal ${i}`, accessRole: "owner" as const, isShown: i < 3, lastSyncedAt: new Date(), syncState: "ok" as const })))
    .returning();
  // 800 events in the 31-day range, on shown calendars (a quarter of them all-day, some declined).
  await db.execute(sql`insert into calendar_events (workspace_id, calendar_id, google_event_id, title, starts_at, ends_at, time_zone, html_link, etag, google_updated_at, my_response, is_all_day, start_date, end_date)
    select ${f.ws.id}, (array[${sql.join(cals.slice(0, 3).map((c) => sql`${c.id}::uuid`), sql`, `)}])[1 + g % 3], 'zz' || g, 'ZZ event ' || g,
      ts, ts + case when g % 4 = 0 then interval '1 day' else interval '45 minutes' end, 'Asia/Kolkata', 'https://example.com/e', 'e', now(),
      case when g % 20 = 0 then 'declined' else 'accepted' end, g % 4 = 0, case when g % 4 = 0 then ts::date end, case when g % 4 = 0 then (ts + interval '1 day')::date end
    from (select g, timestamptz '2026-12-01T00:00:00Z' + (g * 31 * 24 * 60 / ${EVENTS} || ' minutes')::interval as ts from generate_series(1, ${EVENTS}) g) s`);
  // The 20,000-row table (Due spread over two years) and a small one; the fixture's own table is the third (small) source.
  const mkTable = async (title: string, n: number) => {
    const [t] = await db.insert(pages).values({ ...f.base, title, kind: "database" }).returning();
    const [due] = await db.insert(databaseProps).values({ databasePageId: t.id, name: "Due", type: "date", options: [], config: { date: { format: "full", time: "none", range: false } }, position: "a1" } as never).returning();
    await db.execute(sql`insert into pages (workspace_id, owner_id, created_by, parent_id, title, props, row_number, position)
      select ${f.ws.id}, ${me.id}, ${me.id}, ${t.id}, 'ZZ row ' || g, jsonb_build_object(${due.id}::text, to_char(date '2026-01-01' + (g % 730), 'YYYY-MM-DD')), g, 'b' || lpad(g::text, 6, '0') from generate_series(1, ${n}) g`);
    return { t, due };
  };
  const big = await mkTable("ZZ Big table", BIG);
  const small = await mkTable("ZZ Small table", 60);
  for (let i = 0; i < 40; i++) await f.row(`ZZ fixture row ${i}`, { [f.due.id]: `2026-12-${String(1 + (i % 28)).padStart(2, "0")}` });
  await db.execute(sql`analyze pages; analyze calendar_events`);
  await db.insert(calendarSources).values([
    { workspaceId: f.ws.id, tableId: big.t.id, dateFieldId: big.due.id, name: "ZZ Big", colour: "blue" as const, createdBy: me.id, updatedBy: me.id },
    { workspaceId: f.ws.id, tableId: small.t.id, dateFieldId: small.due.id, name: "ZZ Small", colour: "green" as const, createdBy: me.id, updatedBy: me.id },
    { workspaceId: f.ws.id, tableId: f.table.id, dateFieldId: f.due.id, name: "ZZ Fixture", colour: "orange" as const, createdBy: me.id, updatedBy: me.id },
  ]);
  console.log(`${EVENTS} events on 3 shown calendars, sources: ${BIG.toLocaleString()} rows + 60 + 40`);

  const WEEK = { from: "2026-12-07T00:00:00Z", to: "2026-12-14T00:00:00Z" };
  const MONTH = { from: "2026-12-01T00:00:00Z", to: "2027-01-01T00:00:00Z" };
  const run = async (label: string, r: { from: string; to: string }) => {
    const res = await getCalendarRange(me as never, r);
    const bad = res.sources.filter((s) => s.state !== "ok");
    if (bad.length) console.log(`  warning: sources not ok: ${JSON.stringify(bad)}`);
    line(label, await stats(() => getCalendarRange(me as never, r)), res.items.length, res.sources.length);
  };
  await run("one week", WEEK);
  await run("31 days", MONTH);
  // Where the time goes: the 3 sources alone (the 20,000-row table is the heavy one).
  const { tableItemsInRange } = await import("../src/server/calendar/rows");
  const srcOnly = await tableItemsInRange(me as never, MONTH);
  line("  3 sources alone, 31 days", await stats(() => tableItemsInRange(me as never, MONTH)), srcOnly.items.length, srcOnly.sources.length);
  // Worst case for the events query: all 800 inside the one week.
  await db.execute(sql`update calendar_events set starts_at = timestamptz '2026-12-07T00:00:00Z' + (starts_at - timestamptz '2026-12-01T00:00:00Z') / 31 * 7, ends_at = timestamptz '2026-12-07T00:00:00Z' + (starts_at - timestamptz '2026-12-01T00:00:00Z') / 31 * 7 + interval '45 minutes', is_all_day = false, start_date = null, end_date = null where workspace_id = ${f.ws.id}`);
  await run("one week, all 800 events inside", WEEK);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  try {
    const w = f.ws.id;
    await db.execute(sql`delete from calendar_events where workspace_id = ${w}`);
    await db.execute(sql`delete from google_calendars where workspace_id = ${w}`);
    await db.execute(sql`delete from user_connections where workspace_id = ${w}`);
    await purgeAuditLog(db, [w]);
    await f.cleanup();
  } catch (e) {
    console.error("cleanup failed", e);
    process.exitCode = 1;
  }
  const [left] = await db.execute<{ n: number }>(sql`select (select count(*) from workspaces where name like 'ZZ perf-%' or name like 'ZZ cal %')::int as n`);
  console.log(`cleanup done, scratch workspaces left: ${left.n}`);
  process.exit();
}
