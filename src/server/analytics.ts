/*
 * 7.4 page analytics for any kind of page (page, database, row): counters, not events.
 * - Writes: a view or edit is one atomic upsert into page_stats (per page) and page_person_stats (per page and person),
 *   debounced by the person's own timestamps (src/lib/page-events.ts, shared with the collab process, which records
 *   body edits). The history of changes (sharing, links, exports, ...) stays in audit_log and is listed from there.
 * - Reads (pageAnalytics, pageActivity, pageStats): editors and people with Full access only.
 * No "server-only" here (and ./pages, which has it, loads lazily) so analytics.db.test.ts can run the writes.
 */
import { sql } from "drizzle-orm";
import { AUDIT_KIND, EVENT_KINDS, KIND_FILTERS, STAT_SQL, statParams, tracksViews, type DebouncedKind, type EventKind } from "@/lib/page-events";
import { atLeast } from "@/lib/access";
import { canManageOrg } from "@/lib/org";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

/** One debounced view or edit (see VIEW_SQL and EDIT_SQL). */
export const recordDebounced = (pageId: string, userId: string, kind: DebouncedKind) => db.$client.unsafe(STAT_SQL[kind], statParams(pageId, userId, kind));

const warn = (what: string) => (e: unknown) => console.warn(`[analytics] ${what} not recorded:`, e instanceof Error ? e.message : e);

/** A view when the page opens, unless the workspace turned view tracking off. Never holds up or fails the page. */
export function recordPageView(userId: string, pageId: string, workspaceSettings: unknown) {
  if (tracksViews(workspaceSettings)) void recordDebounced(pageId, userId, "view").catch(warn("view"));
}

/** A property edit on a row (body edits are recorded by the collab process). */
export const recordEdit = (userId: string, pageId: string) => void recordDebounced(pageId, userId, "edit").catch(warn("edit"));

/** For pages that don't go through getPageExtras (databases, dashboards): looks the workspace setting up first. */
export const recordViewFor = (user: Pick<CurrentUser, "id" | "workspaceId">, pageId: string) =>
  void db
    .select({ settings: schema.workspaces.settings })
    .from(schema.workspaces)
    .where(sql`${schema.workspaces.id} = ${user.workspaceId}`)
    .then(([ws]) => recordPageView(user.id, pageId, ws?.settings))
    .catch(warn("view"));

/* Reads ---------------------------------------------------------------------------------------------------- */

async function editorAccess(user: CurrentUser, pageId: string) {
  const { AppError, pageAccess } = await import("./pages");
  const a = await pageAccess(user, pageId);
  if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
  if (!atLeast(a.level, "edit")) throw new AppError("FORBIDDEN", "Only people who can edit this page see its analytics.");
  return a;
}

const iso = (d: unknown) => (d ? new Date(d as string | Date).toISOString() : null);

/** Totals, last view and edit (who, when) and the per-person list, all from the counters. */
export async function pageAnalytics(user: CurrentUser, pageId: string) {
  const a = await editorAccess(user, pageId);
  const [s] = [
    ...(await db.execute<{ views: number; edits: number; lv: Date | null; lv_name: string | null; le: Date | null; le_name: string | null }>(sql`
      select s.view_count views, s.edit_count edits, s.last_viewed_at lv, v.name lv_name, s.last_edited_at le, e.name le_name
      from page_stats s left join users v on v.id = s.last_viewed_by left join users e on e.id = s.last_edited_by
      where s.page_id = ${pageId}`)),
  ];
  const people = [
    ...(await db.execute<{ id: string; name: string; views: number; last_view: Date | null; edits: number; last_edit: Date | null }>(sql`
      select u.id, u.name, p.views, p.last_viewed_at last_view, p.edits, p.last_edited_at last_edit
      from page_person_stats p join users u on u.id = p.user_id where p.page_id = ${pageId}
      order by greatest(p.last_viewed_at, p.last_edited_at) desc nulls last, u.name`)),
  ];
  const { workspaces } = schema;
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(sql`${workspaces.id} = ${user.workspaceId}`);
  return {
    totals: { views: s?.views ?? 0, viewers: people.filter((p) => p.views > 0).length, edits: s?.edits ?? 0 },
    lastViewed: s?.lv ? { name: s.lv_name, at: iso(s.lv)! } : null,
    lastEdited: s?.le ? { name: s.le_name, at: iso(s.le)! } : null,
    people: people.map((p) => ({ id: p.id, name: p.name, views: p.views, lastViewed: iso(p.last_view), edits: p.edits, lastEdited: iso(p.last_edit) })),
    tracking: tracksViews(ws?.settings),
    kind: a.page.kind,
  };
}
export type PageAnalytics = Awaited<ReturnType<typeof pageAnalytics>>;

export const PAGE_SIZE = 30;
const KIND_OF_AUDIT = sql.raw(`case a.action ${Object.entries(AUDIT_KIND).map(([k, v]) => `when '${k}' then '${v}'`).join(" ")} else 'other' end`);

/** Who submitted something (a hashed address, a browser) is for owners and admins; page editors see the event only. */
const PRIVATE_DETAIL = ["ipHash", "userAgent"];
const stripPrivate = (detail: Record<string, unknown>) => Object.fromEntries(Object.entries(detail ?? {}).filter(([k]) => !PRIVATE_DETAIL.includes(k)));

/** The activity list: the page's audit_log rows, newest first, filtered by filter ids (KIND_FILTERS) and person, paged. */
export async function pageActivity(user: CurrentUser, pageId: string, o: { filters?: string[]; userId?: string | null; offset?: number }) {
  await editorAccess(user, pageId);
  const kinds = o.filters?.length ? KIND_FILTERS.filter((f) => o.filters!.includes(f.id)).flatMap((f) => f.kinds) : [];
  const kindIn = kinds.length ? sql`and kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})` : sql``;
  const who = o.userId ? sql`and user_id = ${o.userId}::uuid` : sql``;
  const offset = Math.max(0, Math.floor(o.offset ?? 0));
  const rows = [...(await db.execute<{ id: string; kind: EventKind; user_id: string | null; name: string | null; at: Date; detail: Record<string, unknown> }>(sql`
    select x.id, x.kind, x.user_id, u.name, x.at, x.detail from (
      select a.id::text, ${KIND_OF_AUDIT} as kind, a.actor_id as user_id, a.created_at as at, a.detail || jsonb_build_object('action', a.action) as detail from audit_log a where a.page_id = ${pageId}
    ) x left join users u on u.id = x.user_id
    where true ${kindIn} ${who}
    order by x.at desc, x.id limit ${PAGE_SIZE + 1} offset ${offset}`))];
  return {
    events: rows.slice(0, PAGE_SIZE).map((r) => ({ id: r.id, kind: (EVENT_KINDS as readonly string[]).includes(r.kind) ? r.kind : ("other" as EventKind), userId: r.user_id, name: r.name, at: iso(r.at)!, detail: canManageOrg(user.role) ? r.detail : stripPrivate(r.detail) })),
    more: rows.length > PAGE_SIZE,
  };
}
export type PageActivity = Awaited<ReturnType<typeof pageActivity>>;

/** The "N views" line under a title: null for people who can't see analytics. */
export async function pageStats(user: CurrentUser, pageId: string) {
  const { pageAccess } = await import("./pages");
  const a = await pageAccess(user, pageId);
  if (!a?.level || !atLeast(a.level, "edit")) return null;
  const [r] = [...(await db.execute<{ views: number }>(sql`select coalesce(max(view_count), 0)::int views from page_stats where page_id = ${pageId}`))];
  const [editor] = a.page.lastEditedBy ? await db.select({ name: schema.users.name }).from(schema.users).where(sql`${schema.users.id} = ${a.page.lastEditedBy}`) : [];
  return { views: r.views, lastEdit: a.page.lastEditedAt ? { name: editor?.name ?? null, at: a.page.lastEditedAt.toISOString() } : null };
}
export type PageStats = NonNullable<Awaited<ReturnType<typeof pageStats>>>;
