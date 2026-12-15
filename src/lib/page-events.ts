/*
 * 7.4 page analytics: counters, not events. Per page (page_stats) and per page and person (page_person_stats) the
 * app keeps counts and the latest times, upserted in place, so the data is bounded by pages and people x pages.
 * The history of changes lives in audit_log. Shared by the app (src/server/analytics.ts), the collab process
 * (server/collab.ts) and the panel. No imports, so every one of them can load it.
 */

/** What the activity list shows: audit_log rows of a page, by kind. */
export const EVENT_KINDS = ["comment", "exported", "shared", "unshared", "permission", "other"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const KIND_LABEL: Record<EventKind, string> = {
  comment: "Commented",
  exported: "Exported",
  shared: "Shared",
  unshared: "Unshared",
  permission: "Changed access",
  other: "Other",
};

/** Filter chips in the activity list: a label and the kinds it covers. */
export const KIND_FILTERS: { id: string; label: string; kinds: EventKind[] }[] = [
  { id: "sharing", label: "Sharing and access", kinds: ["shared", "unshared", "permission"] },
  { id: "comment", label: "Comments", kinds: ["comment"] },
  { id: "exported", label: "Exports", kinds: ["exported"] },
];

/** audit_log actions with a page that count as timeline events, and the kind each shows as. Anything else with a page is "other". */
export const AUDIT_KIND: Record<string, EventKind> = {
  "share.add": "shared",
  "share.change": "permission",
  "share.remove": "unshared",
  "access.restrict": "permission",
  "access.inherit": "permission",
  "link.create": "shared",
  "link.change": "permission",
  "link.revoke": "unshared",
  "visitor.comment": "comment",
  "table.export": "exported",
  "table.import": "other",
};

/** A view counts once per person and page per 30 minutes; an edit once per 5-minute stretch (the stretch slides while they keep editing). */
export const DEBOUNCE = { view: { seconds: 30 * 60 }, edit: { seconds: 5 * 60 } } as const;
export type DebouncedKind = keyof typeof DEBOUNCE;

/**
 * A view as one atomic statement. Params: $1 page, $2 person, $3 window seconds. The person's row is upserted and only
 * counts (and only then touches the page's row) when their last view is older than the window.
 * Text statements so the app (drizzle's client) and the collab process (postgres.js) run the same SQL.
 */
export const VIEW_SQL = `
with p as (
  insert into page_person_stats (page_id, user_id, views, last_viewed_at) values ($1::uuid, $2::uuid, 1, now())
  on conflict (page_id, user_id) do update set views = page_person_stats.views + 1, last_viewed_at = now()
  where page_person_stats.last_viewed_at is null or page_person_stats.last_viewed_at < now() - make_interval(secs => $3::int)
  returning 1)
insert into page_stats (page_id, view_count, last_viewed_at, last_viewed_by)
select $1::uuid, 1, now(), $2::uuid from p
on conflict (page_id) do update set view_count = page_stats.view_count + 1, last_viewed_at = now(), last_viewed_by = $2::uuid`;

/**
 * An edit: the person's last_edited_at always moves to now (the window slides); the counts go up only when the
 * previous edit was older than the window. Same params as VIEW_SQL.
 * ponytail: the page-level count reads the person's old time without a lock, so two simultaneous first edits by one person
 * can count the page twice (the person's own count stays exact). Edits are saved per person one at a time, so left as is.
 */
export const EDIT_SQL = `
with old as (select last_edited_at from page_person_stats where page_id = $1::uuid and user_id = $2::uuid),
p as (
  insert into page_person_stats (page_id, user_id, edits, last_edited_at) values ($1::uuid, $2::uuid, 1, now())
  on conflict (page_id, user_id) do update set last_edited_at = now(),
    edits = page_person_stats.edits + case when page_person_stats.last_edited_at is null or page_person_stats.last_edited_at < now() - make_interval(secs => $3::int) then 1 else 0 end
  returning 1)
insert into page_stats (page_id, edit_count, last_edited_at, last_edited_by)
select $1::uuid, case when exists (select 1 from old where old.last_edited_at >= now() - make_interval(secs => $3::int)) then 0 else 1 end, now(), $2::uuid from p
on conflict (page_id) do update set edit_count = page_stats.edit_count + excluded.edit_count, last_edited_at = now(), last_edited_by = $2::uuid`;

export const STAT_SQL = { view: VIEW_SQL, edit: EDIT_SQL } as const;
/** The params for VIEW_SQL / EDIT_SQL, as strings so any driver sends them the same way. */
export const statParams = (pageId: string, userId: string, kind: DebouncedKind) => [pageId, userId, String(DEBOUNCE[kind].seconds)];

/** Setting key in workspaces.settings: false stops recording views (edits and the audit trail carry on). */
export const TRACK_VIEWS_KEY = "analytics.trackViews";
export const tracksViews = (settings: unknown) => (settings as Record<string, unknown> | null)?.[TRACK_VIEWS_KEY] !== false;
