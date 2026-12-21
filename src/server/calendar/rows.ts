import "server-only";
/*
 * 7.4 table rows on the calendar (PBS-7.4.2, 7.4.8, task T5/T6). Rows come through runView with the source's saved-view filter (sorts and
 * grouping dropped) and are then cut to what the viewer may open, row by row (row shares included). A source never widens access.
 */
import { and, eq, sql } from "drizzle-orm";
import type { CalendarItemData } from "@/components/calendar/CalendarItem";
import { atLeast, type Level } from "@/lib/access";
import { MAX_ITEMS_PER_SOURCE, SOURCE_TIMEOUT_MS } from "@/lib/calendar/config";
import type { Range, SourceStatus } from "@/lib/calendar/contracts";
import { spanToItem, type Span } from "@/lib/calendar/move";
import { parseDate } from "@/lib/props/registry";
import type { Prop } from "@/lib/props/types";
import { dateIn } from "@/lib/views/apply";
import { defaultSpec, readViewSpec } from "@/lib/views/spec";
import type { OptionColor } from "@/lib/props/types";
import { db, schema } from "../db";
import { getProps } from "../databases";
import { workspaceMeta } from "../meetings/core";
import { pageAccess, pageLevels } from "../pages";
import { runView, type TableRow } from "../views";
import type { CalendarUser } from "./action";
import { calendarZone } from "./page-gate";

const { pages, calendarSources, calendarPrefs, databaseViews, notifications } = schema;
export type SourceRow = typeof calendarSources.$inferSelect;

/** Field types a source can use. A formula's date is shown but never moved. */
export const SOURCE_FIELD_TYPES = ["date", "formula"] as const;
export const isDateField = (p: Pick<Prop, "type">) => (SOURCE_FIELD_TYPES as readonly string[]).includes(p.type);
type HasDateConfig = { config?: { date?: { time?: string; range?: boolean } } | null };
const dateCfg = (p: HasDateConfig) => ({ time: p.config?.date?.time ?? "none", range: Boolean(p.config?.date?.range) });
/** Whether a field holds times (date and time) and whether one value is a range. */
export const fieldShape = (p: HasDateConfig) => ({ canTime: dateCfg(p).time !== "none", range: dateCfg(p).range });

/** Levels of many rows at once: loads each row's ancestors and walks the same chain rules as the sidebar (pageLevels). */
export async function levelsOf(user: CalendarUser, ids: string[]): Promise<Map<string, Level | null>> {
  if (!ids.length) return new Map();
  const chain = await db.execute<{ id: string; parent_id: string | null; teamspace_id: string | null; owner_id: string | null; kind: string; access_restricted: boolean }>(sql`
    with recursive up as (
      select id, parent_id, teamspace_id, owner_id, kind, access_restricted, 0 as depth from pages where workspace_id = ${user.workspaceId} and id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
      union
      select p.id, p.parent_id, p.teamspace_id, p.owner_id, p.kind, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select distinct id, parent_id, teamspace_id, owner_id, kind, access_restricted from up`);
  return pageLevels(user, [...chain].map((c) => ({ id: c.id, parentId: c.parent_id, teamspaceId: c.teamspace_id, ownerId: c.owner_id, kind: c.kind, accessRestricted: c.access_restricted })));
}

/** Why a source can't draw, or null when it can. Reads only structure (page, field, view), never rows. */
export async function diagnose(s: Pick<SourceRow, "workspaceId" | "tableId" | "viewId" | "dateFieldId" | "endDateFieldId">): Promise<string | null> {
  const [table] = await db.select({ kind: pages.kind, deletedAt: pages.deletedAt }).from(pages).where(and(eq(pages.id, s.tableId), eq(pages.workspaceId, s.workspaceId)));
  if (!table || table.kind !== "database") return "The table was deleted";
  if (table.deletedAt) return "The table is in Trash";
  const props = await getProps(s.tableId);
  const date = props.find((p) => p.id === s.dateFieldId);
  if (!date) return "The date field was deleted";
  if (!isDateField(date)) return `${date.name} is no longer a date field`;
  if (s.endDateFieldId) {
    const end = props.find((p) => p.id === s.endDateFieldId);
    if (!end) return "The end date field was deleted";
    if (!isDateField(end)) return `${end.name} is no longer a date field`;
  }
  if (s.viewId) {
    const [v] = await db.select({ id: databaseViews.id }).from(databaseViews).where(and(eq(databaseViews.id, s.viewId), eq(databaseViews.databasePageId, s.tableId)));
    if (!v) return "The saved view was deleted";
  }
  return null;
}

/** Sets the stored state when diagnose disagrees with it. One inbox alert to the creator when it newly breaks; it is armed again by a repair. */
export async function syncStatus(s: SourceRow, reason: string | null): Promise<void> {
  const alertId = `calendar-source:${s.id}`;
  if (reason && (s.status !== "broken" || s.statusReason !== reason)) {
    await db.update(calendarSources).set({ status: "broken", statusReason: reason, pushStatus: s.pushEnabled ? "paused" : s.pushStatus, pushStatusReason: s.pushEnabled ? reason : s.pushStatusReason }).where(eq(calendarSources.id, s.id));
    await db
      .insert(notifications)
      .values({ workspaceId: s.workspaceId, userId: s.createdBy, pageId: s.tableId, kind: "sent_to_you", sourceId: alertId, detail: { subject: `‘${s.name}’ stopped showing on the calendar`, message: `${reason}.` } })
      .onConflictDoNothing();
  } else if (!reason && s.status === "broken") {
    await db.update(calendarSources).set({ status: "ok", statusReason: null, ...(s.pushEnabled && s.pushStatus === "paused" ? { pushStatus: "active" as const, pushStatusReason: null } : {}) }).where(eq(calendarSources.id, s.id));
    await db.delete(notifications).where(and(eq(notifications.userId, s.createdBy), eq(notifications.sourceId, alertId)));
  }
}

const valueOf = (row: Pick<TableRow, "props" | "computed">, p: Pick<Prop, "id" | "type">): { start: string; end: string | null } | null => {
  if (p.type === "formula") {
    const v = row.computed?.[p.id];
    if (v && typeof v === "object" && "start" in v && typeof (v as { start: unknown }).start === "string") {
      const o = v as { start: string; end?: string };
      return parseDate(o.end ? `${o.start}/${o.end}` : o.start);
    }
    return parseDate(v);
  }
  return parseDate(row.props[p.id]);
};

/** A row's stored span for a source: the start field (a range gives its own end) and, when set, the end field. Null when it has no date. */
export function spanOfRow(row: Pick<TableRow, "props" | "computed">, date: Pick<Prop, "id" | "type">, endField?: Pick<Prop, "id" | "type"> | null): Span | null {
  const a = valueOf(row, date);
  if (!a) return null;
  let end = a.end;
  if (!end && endField) {
    const b = valueOf(row, endField);
    end = b ? (b.end ?? b.start) : null;
  }
  return { start: a.start, end };
}

export type SourceRead = { rows: { row: TableRow; span: Span; canEdit: boolean }[]; undated: number; props: Prop[]; date: Prop; end: Prop | null; tableLevel: Level | null };

const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const WIDE = { start: "1970-01-01", end: "2100-12-31" };

/**
 * One source's rows for the viewer. `days` (inclusive "YYYY-MM-DD") limits the dated rows; undated rows are always counted.
 * Throws when the source is broken (the caller has checked with diagnose).
 */
export async function readSourceRows(user: CalendarUser, s: SourceRow, days?: { start: string; end: string }): Promise<SourceRead> {
  const props = (await getProps(s.tableId)) as Prop[];
  const date = props.find((p) => p.id === s.dateFieldId)!;
  const end = props.find((p) => p.id === s.endDateFieldId) ?? null;
  let spec = readViewSpec(defaultSpec(), props);
  if (s.viewId) {
    const [v] = await db.select({ spec: databaseViews.spec }).from(databaseViews).where(eq(databaseViews.id, s.viewId));
    if (v) spec = readViewSpec(v.spec, props);
  }
  // The view's filter only: sorts, grouping and sub-items are dropped, the calendar layout loads every row on the days asked for (M4).
  const flat = { ...spec, type: "calendar" as const, sorts: [], group: null, subGroup: null, search: "", subItems: "flat" as const, calendar: { datePropId: date.id, weekends: true, start: "monday" as const } };
  const data = await runView(user, s.tableId, flat, { window: date.type === "date" && days ? days : WIDE }, { props });
  const all = data.groups.flatMap((g) => g.rows);
  const levels = await levelsOf(user, all.map((r) => r.id));
  const visible = all.filter((r) => atLeast(levels.get(r.id), "view"));
  const out: SourceRead["rows"] = [];
  let undated = 0;
  for (const row of visible) {
    const span = spanOfRow(row, date, end);
    if (!span) {
      undated++;
      continue;
    }
    // An end before the start draws on the start day only.
    const last = span.end && span.end >= span.start ? span.end.slice(0, 10) : span.start.slice(0, 10);
    if (days && (last < days.start || span.start.slice(0, 10) > days.end)) continue;
    out.push({ row, span, canEdit: date.type === "date" && atLeast(levels.get(row.id), "edit") });
  }
  const access = await pageAccess(user, s.tableId);
  return { rows: out, undated, props, date, end, tableLevel: access?.level ?? null };
}

const timeout = <T>(p: Promise<T>, ms: number) =>
  new Promise<T | "timeout">((resolve, reject) => {
    const t = setTimeout(() => resolve("timeout"), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });

export const rowItemId = (sourceId: string, rowId: string) => `row:${sourceId}:${rowId}`;

/** The sources the viewer's calendar uses: switched on, live, not hidden by them. */
async function activeSources(user: CalendarUser) {
  const rows = await db.select().from(calendarSources).where(and(eq(calendarSources.workspaceId, user.workspaceId), eq(calendarSources.showOnCalendar, true), sql`${calendarSources.deletedAt} is null`)).orderBy(calendarSources.createdAt);
  const [prefs] = await db.select({ hidden: calendarPrefs.hiddenSourceIds }).from(calendarPrefs).where(eq(calendarPrefs.userId, user.id));
  const hidden = new Set(prefs?.hidden ?? []);
  return rows.filter((r) => !hidden.has(r.id));
}

/**
 * PBS-7.4.2: table items for `range` from the viewer's switched-on sources, in parallel, each limited to 4 seconds and 1,000 items.
 * A source the viewer can't open at all gives nothing and no name; one reached only through a row share gives those rows with name null.
 */
export async function tableItemsInRange(user: CalendarUser, range: Range): Promise<{ items: CalendarItemData[]; sources: SourceStatus[] }> {
  const [wsTz, viewTz] = await Promise.all([workspaceMeta(user.workspaceId).then((m) => m.timeZone), calendarZone(user)]);
  const days = { start: addDay(range.from.slice(0, 10), -1), end: addDay(range.to.slice(0, 10), 1) }; // slack for zone differences; items are cut exactly below
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const firstDay = dateIn(range.from, viewTz);
  const lastDay = dateIn(new Date(to - 1), viewTz);
  const per = await Promise.all(
    (await activeSources(user)).map(async (s): Promise<{ items: CalendarItemData[]; status: SourceStatus | null }> => {
      const base = { sourceId: s.id, colour: s.colour };
      try {
        const reason = await diagnose(s);
        await syncStatus(s, reason);
        const level = (await pageAccess(user, s.tableId))?.level ?? null;
        if (reason) return { items: [], status: atLeast(level, "view") ? { ...base, name: s.name, state: "broken", reason } : null };
        const read = await timeout(readSourceRows(user, s, days), SOURCE_TIMEOUT_MS);
        if (read === "timeout") return { items: [], status: atLeast(level, "view") ? { ...base, name: s.name, state: "timeout" } : null };
        if (!atLeast(read.tableLevel, "view") && !read.rows.length) return { items: [], status: null };
        const hasEnd = read.date.type === "date" && fieldShape(read.date).range ? true : Boolean(read.end);
        const items: CalendarItemData[] = [];
        for (const { row, span, canEdit } of read.rows) {
          const t = spanToItem(span, wsTz, viewTz);
          const overlaps = t.allDay ? t.start <= lastDay && (t.end ?? addDay(t.start, 1)) > firstDay : Date.parse(t.end ?? t.start) + (t.end ? 0 : 60 * 60_000) > from && Date.parse(t.start) < to;
          if (!overlaps) continue;
          items.push({ id: rowItemId(s.id, row.id), kind: "table", title: row.title, ...t, colour: s.colour as OptionColor, editable: canEdit, ref: { type: "row", sourceId: s.id, tableId: s.tableId, rowId: row.id, hasEnd } });
        }
        items.sort((x, y) => (x.start < y.start ? -1 : x.start > y.start ? 1 : 0));
        const truncated = items.length > MAX_ITEMS_PER_SOURCE;
        const withoutDate = read.undated;
        return {
          items: items.slice(0, MAX_ITEMS_PER_SOURCE),
          status: { ...base, name: atLeast(read.tableLevel, "view") ? s.name : null, state: truncated ? "truncated" : "ok", withoutDate },
        };
      } catch (e) {
        console.error("[calendar] source", s.id, e instanceof Error ? e.message : e);
        return { items: [], status: { ...base, name: s.name, state: "timeout", reason: "Could not load" } };
      }
    }),
  );
  return { items: per.flatMap((p) => p.items), sources: per.flatMap((p) => (p.status ? [p.status] : [])) };
}

/** PRD name: one source's items for a range, through the viewer's own access. */
export async function listRowsInDateRange(user: CalendarUser, sourceId: string, range: Range) {
  const [s] = await db.select().from(calendarSources).where(and(eq(calendarSources.id, sourceId), eq(calendarSources.workspaceId, user.workspaceId), sql`${calendarSources.deletedAt} is null`));
  if (!s) return { items: [] as CalendarItemData[] };
  const all = await tableItemsInRange(user, range);
  return { items: all.items.filter((i) => i.ref?.type === "row" && i.ref.sourceId === sourceId) };
}
