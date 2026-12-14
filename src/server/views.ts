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
import { applyView, groupPath, sliceGroups, type ViewCtx, type ViewGroup, type ViewResult } from "@/lib/views/apply";
import { chartApplySpec, resolveChartConfig } from "@/lib/views/charts";
import { defaultSpec, readViewSpec, type ViewSpec } from "@/lib/views/spec";
import { db, schema } from "./db";
import { getProps, workspacePeople } from "./databases";
import { AppError, pageAccess } from "./pages";
import { attachLinks } from "./relations";
import type { CurrentUser } from "./session";
import { withVolatile } from "./table-engine";

const { pages, databaseViews } = schema;

/** Workspace calendar for "today", relative dates and week buckets. ponytail: fixed until settings carry a time zone (Phase 2 `tables.*`). */
export const TIME_ZONE = "Asia/Kolkata";
export const WEEK_START = "monday" as const;

export type ViewTab = { id: string | null; name: string; personal: boolean; spec: ViewSpec };
/** `cover*`: the row page's cover, for gallery and board card previews (3A). */
export type TableRow = Row & { iconEmoji: string | null; coverUrl?: string | null; coverPosition?: number };
/** What a client needs to draw one view: the result with rows cut per group. */
type DataGroup = Omit<ViewGroup, "rows" | "sub"> & { rows: TableRow[]; sub?: DataGroup[] };
export type ViewData = Omit<ViewResult, "groups"> & { groups: DataGroup[]; all: number };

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
};

/** Runs a spec over a table's rows. `props`/`people` may be passed when the caller already has them. */
export async function runView(user: CurrentUser, databaseId: string, spec: ViewSpec, opts: QueryOpts = {}, have?: { props?: Prop[]; people?: { id: string; name: string }[] }): Promise<ViewData> {
  const search = [spec.search, opts.search ?? ""].filter((s) => s.trim()).join(" ");
  const props = have?.props ?? ((await getProps(databaseId)) as Prop[]);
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
    const pageSize = opts.shown?.__all__ ?? spec.loadLimit;
    const [stored, [{ total }], people] = await Promise.all([
      loadRows(databaseId, { covers: false, limit: pageSize }),
      db.select({ total: sql<number>`count(*)::int` }).from(pages).where(and(eq(pages.parentId, databaseId), isNull(pages.deletedAt))),
      have?.people ?? workspacePeople(user),
    ]);
    const rowTitles = await attachLinks(user, props, stored);
    const ctx: ViewCtx = { me: user.id, databaseId, timeZone: TIME_ZONE, weekStart: WEEK_START, now: new Date(), people: new Map(people.map((p) => [p.id, p.name])), rowTitles };
    const rows = withVolatile(stored, props, { people: new Map(people.map((p) => [p.id, { name: p.name, email: "" }])), now: ctx.now });
    return {
      total,
      all: total,
      calcs: {},
      groups: [{ key: "__all__", label: "", count: total, calcs: {}, rows }],
    } as ViewData;
  }

  const [stored, people] = await Promise.all([loadRows(databaseId, { covers: needsCovers }), have?.people ?? workspacePeople(user)]);
  const rowTitles = await attachLinks(user, props, stored);
  const ctx: ViewCtx = { me: user.id, databaseId, timeZone: TIME_ZONE, weekStart: WEEK_START, now: new Date(), people: new Map(people.map((p) => [p.id, p.name])), rowTitles };
  // Volatile formulas (now/today) aren't stored; the table engine (1D) evaluates them here, on read.
  const rows = withVolatile(stored, props, { people: new Map(people.map((p) => [p.id, { name: p.name, email: "" }])), now: ctx.now });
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
    return { ...full, all: rows.length, groups: full.groups.map((g) => (g.sub ? { ...g, rows: [], sub: g.sub.map((s) => cut(s, groupPath(g.key, s.key))) } : cut(g, g.key))) } as ViewData;
  }
  const slicedSpec =
    spec.type === "calendar" || spec.type === "timeline"
      ? { ...effective, loadLimit: Math.max(effective.loadLimit, 500) as ViewSpec["loadLimit"] }
      : spec.type === "chart" || spec.type === "number"
        ? { ...effective, loadLimit: 0 as never }
        : effective;
  return { ...sliceGroups(full, slicedSpec, opts.shown), all: rows.length } as ViewData;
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
