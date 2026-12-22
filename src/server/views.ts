import "server-only";
/*
 * 7.2 saved views (workspace-plan §3.4): the tabs a table shows and queryView, which runs a view over every
 * row on the server and sends back only the first rows per group (Notion's "load limit + Load more").
 * ponytail: loads every live row of the table per query (one indexed scan, filters in memory); past ~50k rows
 * push filters and sorts into SQL with JSONB expression indexes (the PRD's JSONB rule).
 */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { atLeast } from "@/lib/access";
import type { Prop, Row } from "@/lib/props/types";
import { ALL, applyView, groupPath, sliceGroups, type ViewCtx, type ViewGroup, type ViewResult } from "@/lib/views/apply";
import { monthGrid, monthOf, rowDateSpan, timelineProps, timelineSpan, timelineWindow, todayIn } from "@/lib/views/calendar";
import { chartApplySpec, resolveChartConfig } from "@/lib/views/charts";
import { STOPPED } from "@/lib/recurrence";
import { defaultSpec, readViewSpec, type ViewSpec } from "@/lib/views/spec";
import { db, schema } from "./db";
import { getProps, workspacePeople } from "./databases";
import { hiddenPropIds, stripHidden, withoutHidden } from "./hidden-props";
import { AppError, pageAccess } from "./pages";
import { attachLinks, withReadValues } from "./relations";
import type { CurrentUser } from "./session";

const { pages, databaseViews, recurrences } = schema;

/** Workspace calendar for "today", relative dates and week buckets. ponytail: fixed until settings carry a time zone (Phase 2 `tables.*`). */
export const TIME_ZONE = "Asia/Kolkata";
export const WEEK_START = "monday" as const;

export type ViewTab = { id: string | null; name: string; personal: boolean; spec: ViewSpec };
/** `cover*`: the row page's cover, for gallery and board card previews (3A). `repeat` (7.2.18): the next copy's day,
 * "" when the series is over, "paused", or absent when the row doesn't repeat. */
export type TableRow = Row & { iconEmoji: string | null; coverUrl?: string | null; coverPosition?: number; repeat?: string };
/** What a client needs to draw one view: the result with rows cut per group. */
type DataGroup = Omit<ViewGroup, "rows" | "sub"> & { rows: TableRow[]; sub?: DataGroup[] };
export type ViewData = Omit<ViewResult, "groups"> & { groups: DataGroup[]; all: number; window?: DateWindow };
/** First and last day ("YYYY-MM-DD") a calendar shows. */
export type DateWindow = { start: string; end: string };

/** The tab shown when a table has no saved views yet; saving any change stores it. */
export const defaultTab = (props: Pick<Prop, "id">[]): ViewTab => ({ id: null, name: "Table", personal: false, spec: readViewSpec(defaultSpec(), props) });

/** A table's tabs on its own page: shared views plus my personal ones, in order. Callers check access first. */
export async function listViews(user: CurrentUser, databaseId: string, props: Pick<Prop, "id">[]): Promise<ViewTab[]> {
  const rows = await db
    .select({ id: databaseViews.id, name: databaseViews.name, ownerId: databaseViews.ownerId, spec: databaseViews.spec })
    .from(databaseViews)
    .where(and(eq(databaseViews.databasePageId, databaseId), isNull(databaseViews.hostPageId), or(isNull(databaseViews.ownerId), eq(databaseViews.ownerId, user.id))))
    .orderBy(sql`${databaseViews.position} collate "C"`);
  const tabs = rows.map((v) => ({ id: v.id, name: v.name, personal: v.ownerId !== null, spec: readViewSpec(v.spec, props) }));
  return tabs.length ? tabs : [defaultTab(props)];
}

/** Every live row of a table with its stored results and auto-property values. */
export async function loadRows(databaseId: string, opts?: { covers?: boolean; limit?: number }): Promise<TableRow[]> {
  const base = db
    .select({
      id: pages.id,
      title: pages.title,
      iconEmoji: pages.iconEmoji,
      ...(opts?.covers !== false ? { coverUrl: pages.coverUrl, coverPosition: pages.coverPosition } : {}),
      props: pages.props,
      computed: pages.computed,
      createdAt: pages.createdAt,
      createdBy: pages.createdBy,
      editedAt: pages.lastEditedAt,
      editedBy: pages.lastEditedBy,
      number: pages.rowNumber,
      // Qualified by hand: drizzle drops table names from columns inside a select field, which would bind "id" to recurrences.
      repeat: sql<string | null>`(select case when r.paused_reason is null then coalesce(r.next_date::text, '') else 'paused' end from ${recurrences} r where r.row_id = "pages"."id" and r.paused_reason is distinct from ${STOPPED})`,
    })
    .from(pages)
    .where(and(eq(pages.parentId, databaseId), isNull(pages.deletedAt)))
    .orderBy(sql`${pages.position} collate "C"`);
  const rows = opts?.limit ? await base.limit(opts.limit) : await base;
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    iconEmoji: r.iconEmoji,
    coverUrl: "coverUrl" in r ? r.coverUrl : null,
    coverPosition: "coverPosition" in r ? r.coverPosition : 50,
    props: r.props ?? {},
    computed: r.computed ?? {},
    meta: { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: r.editedAt?.toISOString() ?? null, editedBy: r.editedBy, number: r.number },
    ...(r.repeat !== null ? { repeat: r.repeat } : {}),
  }));
}

export type QueryOpts = {
  /** Rows to show per group path where "Load more" asked for more than the view's load limit. */
  shown?: Record<string, number>;
  /** The toolbar search, on top of the view's own. */
  search?: string;
  /** One group's next rows only: `groupPath(key, sub?)` plus how many it already has. */
  groupKey?: string;
  offset?: number;
  /** Calendar and timeline: the days on screen (M4); default the month grid (calendar) or zoom window (timeline) around today. */
  window?: DateWindow;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The calendar's date column, as CalendarView picks it. */
const calendarProp = (spec: ViewSpec, props: Prop[]) => {
  const dates = props.filter((p) => p.type === "date" || p.type === "created_time" || p.type === "edited_time");
  return dates.find((p) => p.id === spec.calendar?.datePropId) ?? dates.find((p) => p.type === "date") ?? dates[0];
};

/** Runs a spec over a table's rows. `props`/`people` may be passed when the caller already has them. */
export async function runView(user: CurrentUser, databaseId: string, spec: ViewSpec, opts: QueryOpts = {}, have?: { props?: Prop[]; people?: { id: string; name: string }[] }): Promise<ViewData> {
  // 7.6 AC-25: columns hidden from this person never reach a filter, sort, group, calculation or row. A spec that names one loses that part.
  const hidden = await hiddenPropIds(user, databaseId);
  const props = withoutHidden(have?.props ?? ((await getProps(databaseId)) as Prop[]), hidden);
  if (hidden.size) spec = readViewSpec(spec, props);
  const search = [spec.search, opts.search ?? ""].filter((s) => s.trim()).join(" ");
  const needsCovers = (spec.type === "board" || spec.type === "gallery") && spec.card?.preview === "cover";
  const hasCalc = Object.keys(spec.calcs).length > 0;
  const hasColorRules = (spec.colorRules?.length ?? 0) > 0;
  const hasSelfRelation = props.some((p) => p.type === "relation" && p.config?.relation?.databaseId === databaseId);
  const canFastPage =
    (spec.type === "table" || spec.type === "list") &&
    !spec.filter.children.length &&
    !search &&
    !spec.sorts.length &&
    !spec.group &&
    !spec.subGroup &&
    !hasCalc &&
    !hasColorRules &&
    opts.groupKey === undefined &&
    !hasSelfRelation &&
    spec.subItems !== "nested" &&
    spec.subItems !== "top";

  if (canFastPage) {
    const pageSize = opts.shown?.[ALL] ?? spec.loadLimit;
    const [storedAll, [{ total }], people] = await Promise.all([
      loadRows(databaseId, { covers: false, limit: pageSize }),
      db.select({ total: sql<number>`count(*)::int` }).from(pages).where(and(eq(pages.parentId, databaseId), isNull(pages.deletedAt))),
      have?.people ?? workspacePeople(user),
    ]);
    const stored = stripHidden(storedAll, hidden);
    const rowTitles = await attachLinks(user, props, stored);
    const ctx: ViewCtx = { me: user.id, databaseId, timeZone: TIME_ZONE, weekStart: WEEK_START, now: new Date(), people: new Map(people.map((p) => [p.id, p.name])), rowTitles };
    const rows = await withReadValues(user, databaseId, stored, props, people, ctx.now);
    return {
      total,
      all: total,
      calcs: {},
      groups: [{ key: ALL, label: "", count: total, calcs: {}, rows }],
    } as ViewData;
  }

  const [storedAll, people] = await Promise.all([loadRows(databaseId, { covers: needsCovers }), have?.people ?? workspacePeople(user)]);
  const stored = stripHidden(storedAll, hidden);
  const rowTitles = await attachLinks(user, props, stored);
  const ctx: ViewCtx = { me: user.id, databaseId, timeZone: TIME_ZONE, weekStart: WEEK_START, now: new Date(), people: new Map(people.map((p) => [p.id, p.name])), rowTitles };
  // Volatile formulas (now/today) and values read across tables some viewers can't open (C1) aren't stored:
  // the table engine evaluates them here, on read, for this viewer.
  let rows = await withReadValues(user, databaseId, stored, props, people, ctx.now);
  // M4: a calendar gets the rows on its days (plus undated ones), all of them, instead of the first 500.
  let window: DateWindow | undefined;
  const calProp = spec.type === "calendar" ? calendarProp(spec, props) : undefined;
  if (calProp) {
    const w = opts.window && DAY.test(opts.window.start) && DAY.test(opts.window.end) ? opts.window : null;
    const grid = w ? null : monthGrid(monthOf(todayIn(TIME_ZONE)), spec.calendar?.start ?? "monday").days;
    window = w ?? { start: grid![0], end: grid!.at(-1)! };
    rows = rows.filter((r) => {
      const span = rowDateSpan(r, calProp, TIME_ZONE);
      return !span || (span.end >= window!.start && span.start <= window!.end);
    });
  }
  // M4 for the timeline: only bars that touch the window (plus undated rows, listed as "No date").
  const tl = spec.type === "timeline" ? timelineProps(spec.timeline, props) : undefined;
  if (tl?.start) {
    const w = opts.window && DAY.test(opts.window.start) && DAY.test(opts.window.end) ? opts.window : null;
    window = w ?? timelineWindow(spec.timeline?.zoom ?? "month", todayIn(TIME_ZONE));
    rows = rows.filter((r) => {
      const span = timelineSpan(r, tl.start!, tl.end, TIME_ZONE);
      return !span || (span.end >= window!.start && span.start <= window!.end);
    });
  }
  const effective =
    spec.type === "chart"
      ? chartApplySpec(spec, props)
      : spec.type === "number"
        ? chartApplySpec({ ...spec, chart: { ...resolveChartConfig(spec, props), kind: "number", x: undefined, split: undefined } }, props)
        : spec;
  const full = applyView(rows, props, effective, ctx, search);
  if (opts.groupKey !== undefined) {
    const offset = Math.max(0, opts.offset ?? 0);
    const cut = (g: ViewResult["groups"][number], path: string) => ({ ...g, rows: path === opts.groupKey ? g.rows.slice(offset, offset + effective.loadLimit) : [] });
    return { ...full, all: rows.length, window, groups: full.groups.map((g) => (g.sub ? { ...g, rows: [], sub: g.sub.map((s) => cut(s, groupPath(g.key, s.key))) } : cut(g, g.key))) } as ViewData;
  }
  // Calendar and timeline (both windowed above) draw every row they get; charts and numbers only need the groups.
  const slicedSpec =
    spec.type === "calendar" || spec.type === "timeline"
      ? { ...effective, loadLimit: Infinity as never }
      : spec.type === "chart" || spec.type === "number"
        ? { ...effective, loadLimit: 0 as never }
        : effective;
  return { ...sliceGroups(full, slicedSpec, opts.shown), all: rows.length, window } as ViewData;
}

/** A saved view I can open: its table must be viewable, and a personal view must be mine. */
export async function requireView(user: CurrentUser, viewId: string, need: "view" | "edit" = "view") {
  const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, viewId));
  if (!view || (view.ownerId && view.ownerId !== user.id)) throw new AppError("NOT_FOUND", "That view no longer exists.");
  const a = await pageAccess(user, view.databasePageId);
  // A personal view is its owner's to change at any level; a shared one needs Can edit on the table.
  const ok = a?.level && (need === "view" || view.ownerId === user.id || atLeast(a.level, "edit"));
  if (!ok) throw new AppError(a?.level ? "FORBIDDEN" : "NOT_FOUND", a?.level ? "You can't change this view." : "That view no longer exists.");
  return view;
}

/** queryView(user, viewId, opts): one saved view's rows, counts and calculations (§3.4). */
export async function queryView(user: CurrentUser, viewId: string, opts: QueryOpts = {}): Promise<ViewData> {
  const view = await requireView(user, viewId);
  const props = (await getProps(view.databasePageId)) as Prop[];
  return runView(user, view.databasePageId, readViewSpec(view.spec, props), opts, { props });
}
