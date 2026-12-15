/*
 * 7.4 page analytics for any kind of page (page, database, row): what happened to it and when.
 * - Writes: views and edits are debounced into page_events by one statement (src/lib/page-events.ts, shared with the
 *   collab process, which records body edits); the one-off events (created, renamed, moved, commented, ...) are single
 *   inserts through logEvent. Sharing, link and export changes already land in audit_log and are merged in on read.
 * - Reads (pageAnalytics, pageActivity, pageStats): editors and people with Full access only. Days are the reader's
 *   own time zone, sent by the panel.
 * No "server-only" here (and ./pages, which has it, loads lazily) so analytics.db.test.ts can run the writes.
 */
import { sql } from "drizzle-orm";
import { AUDIT_KIND, EVENT_UPSERT_SQL, eventParams, EVENT_KINDS, KIND_FILTERS, tracksViews, type DebouncedKind, type EventKind, type Range } from "@/lib/page-events";
import { atLeast } from "@/lib/access";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

/** One debounced view or edit (see EVENT_UPSERT_SQL). `detail` merges into the row when it folds into an earlier one. */
export const recordDebounced = (pageId: string, userId: string, kind: DebouncedKind, detail: Record<string, unknown> = {}) =>
  db.$client.unsafe(EVENT_UPSERT_SQL, eventParams(pageId, userId, kind, detail));

const warn = (what: string) => (e: unknown) => console.warn(`[analytics] ${what} not recorded:`, e instanceof Error ? e.message : e);

/** A view when the page opens, unless the workspace turned view tracking off. Never holds up or fails the page. */
export function recordPageView(userId: string, pageId: string, workspaceSettings: unknown) {
  if (tracksViews(workspaceSettings)) void recordDebounced(pageId, userId, "view").catch(warn("view"));
}

/** A property or title edit on a page or row. Joins the person's open edit row, like body edits do. */
export const recordEdit = (userId: string, pageId: string, via: "props" | "title") => void recordDebounced(pageId, userId, "edit", { [via]: true }).catch(warn("edit"));

/** For pages that don't go through getPageExtras (databases, dashboards): looks the workspace setting up first. */
export const recordViewFor = (user: Pick<CurrentUser, "id" | "workspaceId">, pageId: string) =>
  void db
    .select({ settings: schema.workspaces.settings })
    .from(schema.workspaces)
    .where(sql`${schema.workspaces.id} = ${user.workspaceId}`)
    .then(([ws]) => recordPageView(user.id, pageId, ws?.settings))
    .catch(warn("view"));

/** A title change: folds into the person's open renaming (typing saves as you go). */
export const recordRename = (userId: string, pageId: string, from: string, to: string) => void recordDebounced(pageId, userId, "renamed", { from, to }).catch(warn("rename"));

/** A one-off event (created, renamed, moved, commented, ...). Never fails the action it belongs to. */
export const logEvent = (userId: string | null, pageId: string, kind: EventKind, detail: Record<string, unknown> = {}) =>
  void db.insert(schema.pageEvents).values({ pageId, userId, kind, detail }).catch(warn(kind));

/* Reads ---------------------------------------------------------------------------------------------------- */

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
};

async function editorAccess(user: CurrentUser, pageId: string) {
  const { AppError, pageAccess } = await import("./pages");
  const a = await pageAccess(user, pageId);
  if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
  if (!atLeast(a.level, "edit")) throw new AppError("FORBIDDEN", "Only people who can edit this page see its analytics.");
  return a;
}

const iso = (d: unknown) => (d ? new Date(d as string | Date).toISOString() : null);
const dayAdd = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const mondayOf = (day: string) => dayAdd(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** The first day of a range's chart and the bucket size ("all" goes weekly past 120 days). Pure, tested. */
export function chartSpan(range: Range, today: string, firstEvent: string | null) {
  if (range !== "all") return { start: dayAdd(today, -({ "7d": 7, "28d": 28, "90d": 90 }[range] - 1)), bucket: "day" as const };
  const start = firstEvent && firstEvent < today ? firstEvent : dayAdd(today, -6);
  const weekly = (Date.parse(today) - Date.parse(start)) / 86_400_000 > 120;
  return { start: weekly ? mondayOf(start) : start, bucket: weekly ? ("week" as const) : ("day" as const) };
}

export async function pageAnalytics(user: CurrentUser, pageId: string, range: Range, tzIn: string) {
  const a = await editorAccess(user, pageId);
  const tz = validZone(tzIn);
  const [bounds] = [...(await db.execute<{ today: string; first: string | null }>(sql`
    select (now() at time zone ${tz})::date::text as today,
           (select (min(at) at time zone ${tz})::date::text from page_events where page_id = ${pageId} and kind in ('view', 'edit')) as first`))];
  const { start, bucket } = chartSpan(range, bounds.today, bounds.first);
  // The window starts at local midnight of the first chart day.
  const since = range === "all" ? sql`'-infinity'::timestamptz` : sql`(${start}::date::timestamp at time zone ${tz})`;
  const [totals] = [...(await db.execute<{ views: number; viewers: number; edits: number; editors: number; comments: number }>(sql`
    select count(*) filter (where kind = 'view')::int views, count(distinct user_id) filter (where kind = 'view')::int viewers,
           count(*) filter (where kind = 'edit')::int edits, count(distinct user_id) filter (where kind = 'edit')::int editors,
           (count(*) filter (where kind = 'comment') + (select count(*) from audit_log where page_id = ${pageId} and action = 'visitor.comment' and created_at >= ${since}))::int comments
    from page_events where page_id = ${pageId} and at >= ${since}`))];
  const series = [...(await db.execute<{ d: string; kind: string; n: number }>(sql`
    select (date_trunc(${bucket}, at at time zone ${tz}))::date::text d, kind, count(*)::int n
    from page_events where page_id = ${pageId} and kind in ('view', 'edit') and at >= ${since} group by 1, 2`))];
  const people = [...(await db.execute<{ id: string; name: string; views: number; last_view: Date | null; edits: number; last_edit: Date | null }>(sql`
    select u.id, u.name, count(*) filter (where e.kind = 'view')::int views, max(e.at) filter (where e.kind = 'view') last_view,
           count(*) filter (where e.kind = 'edit')::int edits, max(e.at) filter (where e.kind = 'edit') last_edit
    from page_events e join users u on u.id = e.user_id
    where e.page_id = ${pageId} and e.kind in ('view', 'edit') and e.at >= ${since} group by u.id, u.name
    order by greatest(max(e.at) filter (where e.kind = 'view'), max(e.at) filter (where e.kind = 'edit')) desc`))];

  const byDay = new Map(series.map((r) => [`${r.d}:${r.kind}`, r.n]));
  const chart: { day: string; views: number; edits: number }[] = [];
  for (let d = start; d <= bounds.today; d = dayAdd(d, bucket === "week" ? 7 : 1)) chart.push({ day: d, views: byDay.get(`${d}:view`) ?? 0, edits: byDay.get(`${d}:edit`) ?? 0 });
  const { workspaces } = schema;
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(sql`${workspaces.id} = ${user.workspaceId}`);
  return {
    range,
    bucket,
    totals,
    chart,
    people: people.map((p) => ({ id: p.id, name: p.name, views: p.views, lastViewed: iso(p.last_view), edits: p.edits, lastEdited: iso(p.last_edit) })),
    tracking: tracksViews(ws?.settings),
    kind: a.page.kind,
  };
}
export type PageAnalytics = Awaited<ReturnType<typeof pageAnalytics>>;

export const PAGE_SIZE = 30;
const KIND_OF_AUDIT = sql.raw(`case a.action ${Object.entries(AUDIT_KIND).map(([k, v]) => `when '${k}' then '${v}'`).join(" ")} else 'other' end`);

/** The timeline: page_events and the page's audit_log rows, newest first, filtered by filter ids (KIND_FILTERS) and person, paged. */
export async function pageActivity(user: CurrentUser, pageId: string, o: { filters?: string[]; userId?: string | null; offset?: number }) {
  await editorAccess(user, pageId);
  const kinds = o.filters?.length ? KIND_FILTERS.filter((f) => o.filters!.includes(f.id)).flatMap((f) => f.kinds) : [];
  const kindIn = kinds.length ? sql`and kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})` : sql``;
  const who = o.userId ? sql`and user_id = ${o.userId}::uuid` : sql``;
  const offset = Math.max(0, Math.floor(o.offset ?? 0));
  const rows = [...(await db.execute<{ id: string; kind: EventKind; user_id: string | null; name: string | null; at: Date; count: number; detail: Record<string, unknown> }>(sql`
    select x.id, x.kind, x.user_id, u.name, x.at, x.count, x.detail from (
      select id::text, kind, user_id, at, count, detail from page_events where page_id = ${pageId}
      union all
      select a.id::text, ${KIND_OF_AUDIT} as kind, a.actor_id, a.created_at, 1, a.detail || jsonb_build_object('action', a.action) from audit_log a where a.page_id = ${pageId}
    ) x left join users u on u.id = x.user_id
    where true ${kindIn} ${who}
    order by x.at desc, x.id limit ${PAGE_SIZE + 1} offset ${offset}`))];
  return {
    events: rows.slice(0, PAGE_SIZE).map((r) => ({ id: r.id, kind: (EVENT_KINDS as readonly string[]).includes(r.kind) ? r.kind : ("other" as EventKind), userId: r.user_id, name: r.name, at: iso(r.at)!, count: r.count, detail: r.detail })),
    more: rows.length > PAGE_SIZE,
  };
}
export type PageActivity = Awaited<ReturnType<typeof pageActivity>>;

/** The "N views" line under a title: null for people who can't see analytics. */
export async function pageStats(user: CurrentUser, pageId: string) {
  const { pageAccess } = await import("./pages");
  const a = await pageAccess(user, pageId);
  if (!a?.level || !atLeast(a.level, "edit")) return null;
  const [r] = [...(await db.execute<{ views: number }>(sql`select count(*)::int views from page_events where page_id = ${pageId} and kind = 'view'`))];
  const [editor] = a.page.lastEditedBy ? await db.select({ name: schema.users.name }).from(schema.users).where(sql`${schema.users.id} = ${a.page.lastEditedBy}`) : [];
  return { views: r.views, lastEdit: a.page.lastEditedAt ? { name: editor?.name ?? null, at: a.page.lastEditedAt.toISOString() } : null };
}
export type PageStats = NonNullable<Awaited<ReturnType<typeof pageStats>>>;
