import { stampFilter } from "@/lib/views/exact";
import type { FilterProblem } from "@/lib/views/exact";
import { blockedClientViews } from "./client-limit";
import "server-only";
/*
 * 7.2 saved views (workspace-plan §3.4): the tabs a table shows and queryView, which runs a view over every
 * row on the server and sends back only the first rows per group (Notion's "load limit + Load more").
 * ponytail: loads every live row of the table per query (one indexed scan, filters in memory); past ~50k rows
 * push filters and sorts into SQL with JSONB expression indexes (the PRD's JSONB rule).
 */
import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import { atLeast } from "@/lib/access";
import { DEFAULTS, readWorkspaceSettings } from "@/lib/appearance";
import { withSources } from "@/lib/props/sources";
import type { Prop, Row } from "@/lib/props/types";
import { ALL, applyView, groupPath, sliceGroups, type ViewCtx, type ViewGroup, type ViewResult } from "@/lib/views/apply";
import { monthGrid, monthOf, rowDateSpan, TIMELINE_PAGE, timelineDep, timelineProps, timelineSpan, timelineWindow, todayIn, UNDATED, UNDATED_PAGE } from "@/lib/views/calendar";
import { chartApplySpec, resolveChartConfig } from "@/lib/views/charts";
import { brokenConditions, sharedChanged, mergeChanged } from "@/lib/views/draft";
import { STOPPED } from "@/lib/recurrence";
import { defaultSpec, readViewSpec, type ViewSpec } from "@/lib/views/spec";
import { db, schema } from "./db";
import { getProps, workspacePeople } from "./databases";
import { addsHiddenRule, filterFits, hasHiddenPart, hiddenPropIds, mergeHiddenRules, stripHidden, withoutHidden } from "./hidden-props";
import { AppError, pageAccess, requireNotTrashed } from "./pages";
import { attachLinks, withReadValues } from "./relations";
import { INDEX_FROM_ROWS, noteViewFields, viewPlan } from "./views-sql";
import { crossRels, onReadIds } from "./table-engine";
import { isClient } from "@/lib/access";
import type { CurrentUser } from "./session";

const { pages, databaseViews, recurrences } = schema;

/** The workspace's time zone (Settings, 7.8), for "today", relative dates and week buckets; Asia/Kolkata unless set. */
export async function workspaceTimeZone(workspaceId: string): Promise<string> {
  const [ws] = await db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  return readWorkspaceSettings(ws?.settings)["workspace.timezone"] ?? DEFAULTS["workspace.timezone"]!;
}
export const WEEK_START = "monday" as const;

export type ViewTab = { id: string | null; name: string; personal: boolean; spec: ViewSpec; /** TB-3 logic 12: filter conditions on deleted fields. */ broken?: number; /** Shared with clients, who see no rows because of it. */ clientsSeeNothing?: FilterProblem; /** The filter has conditions on columns hidden from this person. */ hiddenFilter?: boolean };
/** `cover*`: the row page's cover, for gallery and board card previews (3A). `repeat` (7.2.18): the next copy's day,
 * "" when the series is over, "paused", or absent when the row doesn't repeat. */
export type TableRow = Row & { iconEmoji: string | null; coverUrl?: string | null; coverPosition?: number; repeat?: string };
/** What a client needs to draw one view: the result with rows cut per group. */
type DataGroup = Omit<ViewGroup, "rows" | "sub"> & { rows: TableRow[]; sub?: DataGroup[] };
/** A row not sent whose dependency line reaches one that was: its place among all the rows and the days of its bar. */
export type TimelineGhost = { id: string; index: number; start: string; end: string; deps: string[] };
export type ViewData = Omit<ViewResult, "groups"> & { groups: DataGroup[]; all: number; window?: DateWindow; /** Timeline on screen: every row there is, sent or not. */ timeline?: { total: number; ghosts: TimelineGhost[] }; /** Calendar on screen: rows without a date, and how many of them were sent. */ undated?: { total: number; sent: number }; /** The workspace's, for the views that work out days on screen. */ timeZone: string };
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
  const broken = await brokenCounter(databaseId, props);
  const blocked = await blockedClientViews(user, databaseId, rows.map((v) => v.id));
  const hidden = await hiddenPropIds(user, databaseId);
  const tabs = rows.map((v) => ({ hiddenFilter: hasHiddenPart((v.spec as { filter?: unknown }).filter, hidden), id: v.id, name: v.name, personal: v.ownerId !== null, spec: readViewSpec(v.spec, props), broken: broken(v.spec), ...(blocked.has(v.id) ? { clientsSeeNothing: blocked.get(v.id) } : {}) }));
  // Only personal views (a view-only person saved a quick filter, TB-4): the unsaved "Table" tab stays in front of them.
  return tabs.some((t) => !t.personal) ? tabs : [defaultTab(props), ...tabs];
}

/**
 * What a save of `next` writes over the stored spec `raw`, and whether it changes what TB-3 logic 11 holds behind
 * "Save" (filter, sort, group, visible fields, layout). Rules the saver can't see (hidden columns, AC-25) and
 * conditions on deleted fields (TB-3 logic 12: kept until someone removes them) stay as stored.
 */
export async function viewSave(user: CurrentUser, databaseId: string, raw: unknown, next: ViewSpec, props: Prop[], { dropBroken = false, base }: { dropBroken?: boolean; /** The saved view the sender's screen started from: only what differs from it is written. */ base?: unknown } = {}) {
  const hidden = await hiddenPropIds(user, databaseId);
  if (addsHiddenRule(next, hidden)) throw new AppError("NOT_FOUND", GONE_COLUMN);
  const stored = readViewSpec(raw, props);
  if (base !== undefined) {
    const visible = withoutHidden(props, hidden);
    const seen = readViewSpec(base, visible);
    const current = readViewSpec(raw, visible);
    const theirs = sharedChanged(seen, current);
    const merged = mergeChanged(current, seen, next);
    // A change held behind Save, made on a view someone else has saved since: refuse, don't pick a winner.
    if (theirs && sharedChanged(seen, next) && sharedChanged(current, merged)) throw new AppError("CONFLICT", VIEW_MOVED_ON);
    next = merged;
  }
  const listed = new Set(((raw as Partial<ViewSpec> | null)?.props ?? []).map((p) => p.id));
  // A column the stored view never listed (just added) can be placed anywhere: that isn't a change to the view.
  const unlisted = new Set(listed.size ? next.props.map((p) => p.id).filter((id) => !listed.has(id)) : []);
  const gone = new Set(brokenConditions(raw, new Set(props.map((p) => p.id))));
  const held = sharedChanged(readViewSpec(raw, withoutHidden(props, hidden)), next, unlisted) || (dropBroken && gone.size > 0);
  const kept = dropBroken || !gone.size ? stored : readViewSpec(raw, [...props, ...[...gone].map((id) => ({ id }))]);
  const spec = mergeHiddenRules(kept, next, new Set([...hidden, ...(dropBroken ? [] : gone)]));
  if (!filterFits(spec.filter)) throw new AppError("VALIDATION", "This filter has too many groups or conditions to save.");
  return { held, spec: { ...spec, filter: stampFilter(spec.filter, (raw as Partial<ViewSpec> | null)?.filter, props) } };
}
/** For a column hidden from the person: said as for one that was deleted, and not named. */
export const GONE_COLUMN = "That column no longer exists.";
export const VIEW_MOVED_ON = "Someone else saved this view while you were changing it. Your changes are still here: Reset shows theirs, Save again replaces them with yours.";

/**
 * Takes a tab away (delete, or make personal) unless it is the last one of its table or linked block (TB-3 logic 13).
 * The row lock stops two at once from taking both of the last two.
 */
export async function takeTab(view: { id: string; databasePageId: string; hostPageId: string | null; hostBlockId: string | null; ownerId: string | null }, write: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>) {
  await db.transaction(async (tx) => {
    if (!view.ownerId) {
      const tabs = await tx
        .select({ id: databaseViews.id })
        .from(databaseViews)
        .where(
          and(
            eq(databaseViews.databasePageId, view.databasePageId),
            isNull(databaseViews.ownerId),
            view.hostPageId ? and(eq(databaseViews.hostPageId, view.hostPageId), eq(databaseViews.hostBlockId, view.hostBlockId ?? "")) : isNull(databaseViews.hostPageId),
          ),
        )
        .for("update");
      if (tabs.length <= 1) throw new AppError("CONFLICT", "A table needs at least one view.");
    }
    await write(tx);
  });
}
export const CANT_SAVE_VIEW = "You can't save this view's filters, sorts, groups, fields or layout for everyone. You can still change them for yourself.";

/** How many of a stored spec's filter conditions point at a deleted field. `props` may lack columns hidden from the viewer: those aren't broken. */
export async function brokenCounter(databaseId: string, props: Pick<Prop, "id">[]) {
  const all = new Set([...props, ...((await getProps(databaseId)) as Prop[])].map((p) => p.id));
  return (spec: unknown) => brokenConditions(spec, all).length;
}

/** Every live row of a table with its stored results and auto-property values. */
export async function loadRows(databaseId: string, opts?: { covers?: boolean; limit?: number; where?: SQL; order?: SQL[] }): Promise<TableRow[]> {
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
      // Joined, not looked up row by row: a row has at most one repeat.
      repeat: sql<string | null>`case when ${recurrences.id} is null then null when ${recurrences.pausedReason} is null then coalesce(${recurrences.nextDate}::text, '') else 'paused' end`,
    })
    .from(pages)
    .leftJoin(recurrences, and(eq(recurrences.rowId, pages.id), sql`${recurrences.pausedReason} is distinct from ${STOPPED}`))
    .where(and(eq(pages.parentId, databaseId), isNull(pages.deletedAt), opts?.where))
    .orderBy(...(opts?.order ?? []), sql`${pages.position} collate "C"`);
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
  /** A view being drawn on screen: a timeline gets its first rows and a calendar its first undated ones, each with a count. */
  screen?: boolean;
  /** The API's row cursor: gets the filtered rows, the values they were filtered with and every row (computed values filled in). */
  ordered?: (rows: ViewResult["groups"][number]["rows"], ctx: ViewCtx, all: ViewResult["groups"][number]["rows"]) => void;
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
  const timeZone = await workspaceTimeZone(user.workspaceId);
  const search = [spec.search, opts.search ?? ""].filter((s) => s.trim()).join(" ");
  const needsCovers = (spec.type === "board" || spec.type === "gallery") && spec.card?.preview === "cover";
  const hasCalc = Object.keys(spec.calcs).length > 0;
  const hasColorRules = (spec.colorRules?.length ?? 0) > 0;
  const hasSelfRelation = props.some((p) => p.type === "relation" && p.config?.relation?.databaseId === databaseId);
  const canFastPage =
    !opts.ordered &&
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
    const ctx: ViewCtx = { me: user.id, databaseId, timeZone, weekStart: WEEK_START, now: new Date(), people: new Map(people.map((p) => [p.id, p.name])), rowTitles };
    const rows = await withReadValues(user, databaseId, stored, props, people, ctx.now);
    return {
      total,
      all: total,
      timeZone,
      calcs: {},
      groups: [{ key: ALL, label: "", count: total, calcs: {}, rows }],
    } as ViewData;
  }

  // The same view worked out by the database, where every column it filters or sorts gives the same answer there
  // (views-sql.ts). Never for a client, whose views carry their own limits, and not for anything grouped or totalled.
  const plan =
    !opts.ordered && !isClient(user) && (spec.type === "table" || spec.type === "list") && !search && !spec.group && !spec.subGroup && !hasCalc && !hasColorRules && opts.groupKey === undefined && !hasSelfRelation && spec.subItems !== "nested" && spec.subItems !== "top"
      ? viewPlan(spec, props, { me: user.id, timeZone, weekStart: WEEK_START, now: new Date() })
      : null;
  if (plan) {
    const odd = plan.odd.length ? sql.join(plan.odd, sql` or `) : sql`false`;
    const [counted] = await db
      .select({ total: sql<number>`count(*)::int`, matched: sql<number>`(count(*) filter (where ${plan.where}))::int`, odd: sql<boolean>`coalesce(bool_or(${odd}), false)` })
      .from(pages)
      .where(and(eq(pages.parentId, databaseId), isNull(pages.deletedAt)));
    if (!counted.odd) {
      // Never holds up or fails the view.
      if (counted.total > INDEX_FROM_ROWS) void noteViewFields(db, user.workspaceId, databaseId, timeZone, plan.fields).catch((e) => console.warn("[view-indexes] use not noted:", e instanceof Error ? e.message : e));
      const [storedPage, people] = await Promise.all([loadRows(databaseId, { covers: false, limit: opts.shown?.[ALL] ?? spec.loadLimit, where: plan.where, order: plan.order }), have?.people ?? workspacePeople(user)]);
      const stored = stripHidden(storedPage, hidden);
      const rowTitles = await attachLinks(user, props, stored);
      const ctx: ViewCtx = { me: user.id, databaseId, timeZone, weekStart: WEEK_START, now: new Date(), people: new Map(people.map((p) => [p.id, p.name])), rowTitles };
      const rows = await withReadValues(user, databaseId, stored, props, people, ctx.now);
      return { total: counted.matched, all: counted.total, timeZone, calcs: {}, groups: [{ key: ALL, label: "", count: counted.matched, calcs: {}, rows }] } as ViewData;
    }
  }

  const effective =
    spec.type === "chart"
      ? chartApplySpec(spec, props)
      : spec.type === "number"
        ? chartApplySpec({ ...spec, chart: { ...resolveChartConfig(spec, props), kind: "number", x: undefined, split: undefined } }, props)
        : spec;
  // Where the view is filtered, sorted, grouped, totalled and searched on values the database holds, every row is read
  // with just those values, and only the rows on screen are then read in full. The same applyView decides both ways.
  const dated = spec.type === "calendar" || spec.type === "timeline";
  const calProp = spec.type === "calendar" ? calendarProp(spec, props) : undefined;
  const tl = spec.type === "timeline" ? timelineProps(spec.timeline, props) : undefined;
  const dep = spec.type === "timeline" ? timelineDep(spec.timeline, props) : undefined;
  const onDays = [calProp, tl?.start, tl?.end, dep].filter((p): p is Prop => Boolean(p));
  const used = opts.ordered || (dated && !opts.screen) || spec.subItems === "top" ? null : await storedColumns(databaseId, effective, props, search, onDays);
  const [storedAll, people] = await Promise.all([used ? loadValues(databaseId, used) : loadRows(databaseId, { covers: needsCovers }), have?.people ?? workspacePeople(user)]);
  const stored = stripHidden(storedAll, hidden);
  const rowTitles = await attachLinks(user, used ?? props, stored);
  const ctx: ViewCtx = { me: user.id, databaseId, timeZone, weekStart: WEEK_START, now: new Date(), people: new Map(people.map((p) => [p.id, p.name])), rowTitles };
  // Volatile formulas (now/today) and values read across tables some viewers can't open (C1) aren't stored:
  // the table engine evaluates them here, on read, for this viewer.
  // Of the values put together on read, a narrow read works out only those of the columns it looks at.
  let rows = await withReadValues(user, databaseId, stored, used ?? props, people, ctx.now);
  /** The rows about to be sent, read in full. */
  const inFull = async (result: ViewData): Promise<ViewData> => {
    if (!used) return result;
    const ids = result.groups.flatMap((g) => [...g.rows, ...(g.sub?.flatMap((s) => s.rows) ?? [])].map((r) => r.id));
    const found = ids.length ? stripHidden(await loadRows(databaseId, { covers: needsCovers, where: sql`${pages.id} in (select jsonb_array_elements_text(${JSON.stringify([...new Set(ids)])}::jsonb)::uuid)` }), hidden) : [];
    await attachLinks(user, props, found);
    const byId = new Map((await withReadValues(user, databaseId, found, props, people, ctx.now)).map((r) => [r.id, r]));
    // A row deleted between the two reads is left out.
    const take = (rows: TableRow[]) => rows.flatMap((r) => byId.get(r.id) ?? []);
    return { ...result, groups: result.groups.map((g) => ({ ...g, rows: take(g.rows), ...(g.sub ? { sub: g.sub.map((s) => ({ ...s, rows: take(s.rows) })) } : {}) })) };
  };
  // M4: a calendar gets the rows on its days (plus undated ones), all of them, instead of the first 500.
  let window: DateWindow | undefined;
  if (calProp) {
    const w = opts.window && DAY.test(opts.window.start) && DAY.test(opts.window.end) ? opts.window : null;
    const grid = w ? null : monthGrid(monthOf(todayIn(timeZone)), spec.calendar?.start ?? "monday").days;
    window = w ?? { start: grid![0], end: grid!.at(-1)! };
    rows = rows.filter((r) => {
      const span = rowDateSpan(r, calProp, timeZone);
      return !span || (span.end >= window!.start && span.start <= window!.end);
    });
  }
  // M4 for the timeline: only bars that touch the window (plus undated rows, listed as "No date").
  if (tl?.start) {
    const w = opts.window && DAY.test(opts.window.start) && DAY.test(opts.window.end) ? opts.window : null;
    window = w ?? timelineWindow(spec.timeline?.zoom ?? "month", todayIn(timeZone));
    rows = rows.filter((r) => {
      const span = timelineSpan(r, tl.start!, tl.end, timeZone);
      return !span || (span.end >= window!.start && span.start <= window!.end);
    });
  }
  const full = applyView(rows, props, effective, ctx, search);
  opts.ordered?.(full.groups[0]?.rows ?? [], ctx, rows as ViewResult["groups"][number]["rows"]);
  if (opts.groupKey !== undefined) {
    const offset = Math.max(0, opts.offset ?? 0);
    const cut = (g: ViewResult["groups"][number], path: string) => ({ ...g, rows: path === opts.groupKey ? g.rows.slice(offset, offset + effective.loadLimit) : [] });
    return inFull({ ...full, all: rows.length, window, timeZone, groups: full.groups.map((g) => (g.sub ? { ...g, rows: [], sub: g.sub.map((s) => cut(s, groupPath(g.key, s.key))) } : cut(g, g.key))) } as ViewData);
  }
  // Calendar and timeline (both windowed above) draw every row they get; charts and numbers only need the groups.
  const slicedSpec =
    spec.type === "calendar" || spec.type === "timeline"
      ? { ...effective, loadLimit: Infinity as never }
      : spec.type === "chart" || spec.type === "number"
        ? { ...effective, loadLimit: 0 as never }
        : effective;
  const sliced = { ...sliceGroups(full, slicedSpec, dated ? {} : opts.shown), all: rows.length, window, timeZone } as ViewData;
  // On screen, the rows are counted in the order they are drawn: group by group, each group's sub-groups after its own.
  if (opts.screen && tl?.start) {
    const limit = Math.max(TIMELINE_PAGE, opts.shown?.[ALL] ?? 0);
    const order = drawn(sliced);
    const index = new Map(order.map((r, i) => [r.id, i]));
    const ghosts = new Map<string, TimelineGhost>();
    const ghost = (id: string, i: number) => {
      const had = ghosts.get(id);
      if (had) return had;
      const span = timelineSpan(order[i], tl.start!, tl.end, timeZone);
      if (!span) return undefined;
      const g = { id, index: i, ...span, deps: [] as string[] };
      ghosts.set(id, g);
      return g;
    };
    if (dep) {
      // Rows not sent have no links yet: theirs are read to find the lines that reach a sent row.
      order.forEach((r, i) => {
        const raw = (r.props as Record<string, unknown>)[dep.id];
        if (!Array.isArray(raw)) return;
        for (const x of raw) {
          const from = typeof x === "string" ? x : (x as { id?: string })?.id;
          const j = from ? index.get(from) : undefined;
          if (j === undefined || (i < limit) === (j < limit)) continue;
          if (i < limit) ghost(from!, j);
          else ghost(r.id, i)?.deps.push(from!);
        }
      });
    }
    let n = 0;
    return inFull({ ...keepRows(sliced, () => n++ < limit), timeline: { total: order.length, ghosts: [...ghosts.values()] } });
  }
  if (opts.screen && calProp) {
    const limit = Math.max(UNDATED_PAGE, opts.shown?.[UNDATED] ?? 0);
    let total = 0;
    const kept = keepRows(sliced, (r) => Boolean(rowDateSpan(r, calProp, timeZone)) || total++ < limit);
    return inFull({ ...kept, undated: { total, sent: Math.min(total, limit) } });
  }
  return inFull(sliced);
}

/** The rows of a result in the order a client lists them (cards.tsx allRows). */
const drawn = (res: ViewData) => res.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((s) => s.rows)]);

/** `keep` is asked about each row in that order. */
function keepRows(res: ViewData, keep: (row: DataGroup["rows"][number]) => boolean): ViewData {
  return { ...res, groups: res.groups.map((g) => ({ ...g, rows: g.rows.filter(keep), ...(g.sub ? { sub: g.sub.map((s) => ({ ...s, rows: s.rows.filter(keep) })) } : {}) })) };
}

/** The columns this view filters, sorts, groups, totals or searches, and those their values come from, when all are stored; else null. */
async function storedColumns(databaseId: string, spec: ViewSpec, props: Prop[], search: string, also: Prop[]): Promise<Prop[] | null> {
  const ids = new Set<string>();
  const walk = (g: ViewSpec["filter"]) => g.children.forEach((c) => ("children" in c ? walk(c) : ids.add(c.propId)));
  walk(spec.filter);
  for (const s of spec.sorts) ids.add(s.propId);
  for (const id of [spec.group?.propId, spec.subGroup?.propId, spec.columnTotal?.propId, ...Object.keys(spec.calcs)]) if (id) ids.add(id);
  for (const p of also) ids.add(p.id);
  if (search) for (const p of props) ids.add(p.id);
  // A formula worked out on reading needs the columns it reads, and theirs (a progress column's source too).
  for (const id of ids) {
    const p = props.find((x) => x.id === id);
    if (p?.type === "formula" || p?.type === "rollup") for (const d of [...(p.config?.formula?.deps ?? []), ...crossRels(p, props)]) ids.add(d);
    const source = p?.type === "progress" ? p.config?.progress?.source : undefined;
    if (source) ids.add(source);
  }
  // Created by is read from tables of who made which row, which this view's narrow read asks (withReadValues).
  const needed = withSources(ids, props, "created_by");
  if (!needed) return null;
  const used = props.filter((p) => needed.has(p.id));
  const onRead = used.some((p) => p.type === "formula" || p.type === "rollup") ? await onReadIds(db, databaseId, props) : new Set<string>();
  // One that reads rows of another table would read them for every row: those are read in full.
  return used.some((p) => onRead.has(p.id) && (p.type !== "formula" || crossRels(p, props).length)) ? null : used;
}

/** Every live row with the values of `columns` alone (and its title, number and who changed it when), in table order. */
async function loadValues(databaseId: string, columns: Prop[]): Promise<TableRow[]> {
  // A long text in a column nobody is looking at isn't worth sending 20,000 times.
  const only = (column: SQL) => (columns.length > 8 ? column : sql.join([sql`'{}'::jsonb`, ...columns.map((p) => sql`case when ${column} ? ${p.id} then jsonb_build_object(${p.id}::text, ${column} -> ${p.id}::text) else '{}'::jsonb end`)], sql` || `));
  // The two times are turned into text row by row, so they are read only for a view that looks at one.
  const times = columns.some((p) => p.type === "created_time" || p.type === "edited_time");
  const found = await db.execute<{ id: string; title: string; props: Record<string, unknown> | null; computed: Record<string, unknown> | null; createdAt: string | null; createdBy: string; editedAt: string | null; editedBy: string | null; number: number | null }>(sql`
    select id, title, ${only(sql`props`)} as props, ${only(sql`computed`)} as computed, ${times ? sql`created_at` : sql`null`} as "createdAt", created_by as "createdBy", ${times ? sql`last_edited_at` : sql`null`} as "editedAt", last_edited_by as "editedBy", row_number as "number"
    from pages where parent_id = ${databaseId} and deleted_at is null order by position collate "C"`);
  const iso = (at: string) => new Date(at).toISOString();
  return [...found].map((r) => ({ id: r.id, title: r.title, iconEmoji: null, props: r.props ?? {}, computed: r.computed ?? {}, meta: { createdAt: r.createdAt ? iso(r.createdAt) : "", createdBy: r.createdBy, editedAt: r.editedAt ? iso(r.editedAt) : null, editedBy: r.editedBy, number: r.number } }));
}

/** A saved view I can open: its table must be viewable, and a personal view must be mine. */
export async function requireView(user: CurrentUser, viewId: string, need: "view" | "edit" = "view") {
  const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, viewId));
  if (!view || (view.ownerId && view.ownerId !== user.id)) throw new AppError("NOT_FOUND", "That view no longer exists.");
  const a = await pageAccess(user, view.databasePageId);
  // A personal view is its owner's to change at any level; a shared one needs Can edit on the table.
  const ok = a?.level && (need === "view" || view.ownerId === user.id || atLeast(a.level, "edit"));
  if (!ok) throw new AppError(a?.level ? "FORBIDDEN" : "NOT_FOUND", a?.level ? "You can't change this view." : "That view no longer exists.");
  if (need === "edit") requireNotTrashed(a!.page);
  return view;
}

/** queryView(user, viewId, opts): one saved view's rows, counts and calculations (§3.4). */
export async function queryView(user: CurrentUser, viewId: string, opts: QueryOpts = {}): Promise<ViewData> {
  const view = await requireView(user, viewId);
  const props = (await getProps(view.databasePageId)) as Prop[];
  return runView(user, view.databasePageId, readViewSpec(view.spec, props), opts, { props });
}

