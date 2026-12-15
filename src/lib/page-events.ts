/*
 * 7.4 page analytics: what can happen to a page, and how often it is written down.
 * Shared by the app (src/server/analytics.ts), the collab process (server/collab.ts) and the panel. No imports,
 * so every one of them can load it.
 */

/** Kinds written to page_events. The timeline also shows kinds that come from audit_log (AUDIT_KIND). */
export const EVENT_KINDS = ["view", "edit", "comment", "created", "renamed", "moved", "duplicated", "trashed", "restored", "exported", "shared", "unshared", "permission", "other"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const KIND_LABEL: Record<EventKind, string> = {
  view: "Viewed",
  edit: "Edited",
  comment: "Commented",
  created: "Created",
  renamed: "Renamed",
  moved: "Moved",
  duplicated: "Duplicated",
  trashed: "Moved to Trash",
  restored: "Restored",
  exported: "Exported",
  shared: "Shared",
  unshared: "Unshared",
  permission: "Changed access",
  other: "Other",
};

/** Filter chips in the timeline: a label and the kinds it covers. */
export const KIND_FILTERS: { id: string; label: string; kinds: EventKind[] }[] = [
  { id: "view", label: "Views", kinds: ["view"] },
  { id: "edit", label: "Edits", kinds: ["edit"] },
  { id: "comment", label: "Comments", kinds: ["comment"] },
  { id: "sharing", label: "Sharing and access", kinds: ["shared", "unshared", "permission"] },
  { id: "lifecycle", label: "Created, renamed, moved", kinds: ["created", "renamed", "moved", "duplicated", "trashed", "restored"] },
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

/**
 * How views and edits fold together. A view is one per person and page per 30 minutes (the window starts at the
 * first view); edits join one row while the person keeps editing with gaps under 5 minutes (the window slides).
 */
export const DEBOUNCE = {
  view: { seconds: 30 * 60, slide: false },
  edit: { seconds: 5 * 60, slide: true },
  /** Typing a title saves as you go: one row per renaming, keeping the first "from". */
  renamed: { seconds: 5 * 60, slide: true },
} as const;
export type DebouncedKind = keyof typeof DEBOUNCE;

/**
 * One debounced event as a single statement: counts up the person's latest row of this kind if it is inside the
 * window, else adds a row. Params: $1 page, $2 person, $3 kind, $4 window seconds, $5 slide, $6 detail (JSON text).
 * A text statement so the app (drizzle's client) and the collab process (postgres.js) run the same SQL.
 */
export const EVENT_UPSERT_SQL = `
with upd as (
  update page_events set at = case when $5::boolean then now() else at end, count = count + 1, detail = detail || ($6::text::jsonb - 'from')
  where id = (select id from page_events where page_id = $1::uuid and user_id = $2::uuid and kind = $3::text
              and at > now() - make_interval(secs => $4::int) order by at desc limit 1)
  returning id)
insert into page_events (page_id, user_id, kind, detail)
select $1::uuid, $2::uuid, $3::text, $6::text::jsonb where not exists (select 1 from upd)`;

/** The params for EVENT_UPSERT_SQL, all as strings so any driver sends them the same way. */
export const eventParams = (pageId: string, userId: string, kind: DebouncedKind, detail: Record<string, unknown> = {}) => {
  const d = DEBOUNCE[kind];
  return [pageId, userId, kind, String(d.seconds), String(d.slide), JSON.stringify(detail)];
};

/** Setting key in workspaces.settings: false stops recording views (edits and the audit trail carry on). */
export const TRACK_VIEWS_KEY = "analytics.trackViews";
export const tracksViews = (settings: unknown) => (settings as Record<string, unknown> | null)?.[TRACK_VIEWS_KEY] !== false;

export const RANGES = ["7d", "28d", "90d", "all"] as const;
export type Range = (typeof RANGES)[number];
export const RANGE_LABEL: Record<Range, string> = { "7d": "7 days", "28d": "28 days", "90d": "90 days", all: "All time" };
