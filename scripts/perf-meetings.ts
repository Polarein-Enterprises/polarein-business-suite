/*
 * 7.3 perf check: 5,000 meetings in a scratch workspace "ZZ perf-…" (own users, @example.com), timings printed, everything deleted.
 *   pnpm tsx --env-file=.env scripts/perf-meetings.ts          (N=5000 by default)
 */
import { purgeAuditLog } from "../src/server/test-support/purge-audit";
import { eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../src/server/db";
import { getMeeting, listMeetings, searchMeetings } from "../src/server/meetings/service";
import { homeRails } from "../src/server/meetings/home";

const N = Number(process.env.N ?? 5000);
const { workspaces, users, teamspaces, teamspaceMembers } = schema;
const tag = `perf-${Date.now()}`;
const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
const time = async <T,>(label: string, fn: () => Promise<T>, runs = 5) => {
  await fn();
  const ts: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn();
    ts.push(performance.now() - t);
  }
  ts.sort((a, b) => a - b);
  console.log(`${label.padEnd(46)} median ${ts[Math.floor(runs / 2)].toFixed(0)} ms, max ${ts[runs - 1].toFixed(0)} ms`);
};
try {
  const mk = async (name: string, role: "admin" | "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const owner = await mk("owner", "admin");
  const member = await mk("member", "member");
  const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: owner.id }).returning();
  for (const u of [owner, member]) await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role: "member", sidebarPosition: "a0" });
  // 40 context pages, then N meetings: 40% owner personal, 30% in the teamspace, 30% on a context page (follow); a third have 3 attendees.
  await db.execute(sql`insert into pages (id, workspace_id, owner_id, title, kind, position, created_by) select gen_random_uuid(), ${ws.id}, ${owner.id}, 'ZZ ctx ' || g, 'page', 'a' || g, ${owner.id} from generate_series(1, 40) g`);
  await db.execute(sql`create temp table zz_m as select gen_random_uuid() as id, g, (case when g % 10 < 4 then 'personal' when g % 10 < 7 then 'teamspace' else 'page' end) as ctx from generate_series(1, ${N}) g`);
  await db.execute(sql`insert into pages (id, workspace_id, owner_id, title, kind, position, created_by, teamspace_id) select id, ${ws.id}, ${owner.id}, 'ZZ meeting ' || g, 'meeting', 'b' || g, ${owner.id}, case when ctx = 'teamspace' then ${ts.id}::uuid end from zz_m`);
  await db.execute(sql`insert into meetings (id, workspace_id, mode, language, status, owner_user_id, context_type, context_id, context_access, teamspace_id, held_at, summary_status)
    select z.id, ${ws.id}, 'in_person', 'en', case when g % 7 = 0 then 'scheduled' else 'ready' end, ${owner.id}, z.ctx,
      case z.ctx when 'teamspace' then ${ts.id}::uuid when 'page' then (select id from pages where workspace_id = ${ws.id} and title = 'ZZ ctx ' || (1 + g % 40)) end,
      case when z.ctx = 'personal' then 'invitees_only' else 'follow' end, case when z.ctx = 'teamspace' then ${ts.id}::uuid end, now() - (g || ' hours')::interval + interval '30 days', 'ready' from zz_m z`);
  await db.execute(sql`insert into meeting_attendees (meeting_id, user_id, display_name, added_by) select z.id, ${member.id}, 'member', ${owner.id} from zz_m z where g % 3 = 0`);
  await db.execute(sql`analyze meetings; analyze pages; analyze meeting_attendees`);
  console.log(`${N} meetings seeded`);
  for (const [who, u] of [["owner", owner], ["member", member]] as const) {
    const me = u as never;
    await time(`list page 1 (${who})`, () => listMeetings(me, {}));
    await time(`list upcoming (${who})`, () => listMeetings(me, { upcoming: true }));
    await time(`list deep cursor (${who})`, async () => {
      const first = await listMeetings(me, { limit: 50 });
      let c = first.nextCursor;
      for (let i = 0; i < 9 && c; i++) c = (await listMeetings(me, { cursor: c, limit: 50 })).nextCursor;
    }, 3);
    await time(`list filtered by teamspace (${who})`, () => listMeetings(me, { teamspaceId: ts.id }));
    await time(`home rails (${who})`, () => homeRails(me));
    await time(`search "meeting 4" (${who})`, () => searchMeetings(me, "meeting 4"));
  }
  const some = (await listMeetings(owner as never, {})).items[0].id;
  await time("meeting page data (getMeeting, owner)", () => getMeeting(owner as never, some));
} catch (e) {
  console.error(e);
} finally {
  await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
  await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
  await purgeAuditLog(db, [ws.id]);
  await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
  await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
  await db.execute(sql`delete from teamspaces where workspace_id = ${ws.id}`);
  const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
  if (ids.length) await db.delete(users).where(inArray(users.id, ids));
  await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  const [left] = await db.execute<{ n: number }>(sql`select (select count(*) from workspaces where name like 'ZZ perf-%')::int as n`);
  console.log(`cleanup done, scratch workspaces left: ${left.n}`);
  process.exit(0);
}
