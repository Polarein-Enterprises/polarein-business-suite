import "server-only";
/*
 * 7.4 table sources (PBS-7.4.2, 7.4.8): which tables, or saved views of a table, are switched on for the calendar. Adding, editing and removing
 * needs Full access on the table page; seeing a source needs only access to the table, and its name stays hidden from everyone else.
 */
import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { atLeast } from "@/lib/access";
import { OPTION_COLORS } from "@/lib/props/registry";
import { MeetingError } from "../meetings/core";
import { db, schema } from "../db";
import { hiddenPropIds } from "../hidden-props";
import { AppError, pageAccess } from "../pages";
import type { CalendarUser } from "./action";
import { queueSourceRemoval } from "./push";
import { diagnose, fieldShape, isDateField, levelsOf, readSourceRows, syncStatus, type SourceRow } from "./rows";

const { pages, calendarSources, calendarPrefs, databaseProps, databaseViews, teamspaces, notifications } = schema;

/** The calendar wrapper only knows MeetingError; page-access failures use AppError with the same codes. */
export async function mapApp<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AppError) throw new MeetingError(e.code, e.message);
    throw e;
  }
}

const uuid = z.uuid();
const colour = z.enum(OPTION_COLORS);
const name = z.string().trim().min(1, "Give the source a label.").max(80, "The label can be up to 80 characters.");
const createInput = z.object({
  kind: z.enum(["table", "view"]),
  tableId: uuid,
  viewId: uuid.nullish(),
  dateFieldId: uuid,
  endDateFieldId: uuid.nullish(),
  name: name.optional(),
  colour: colour.optional(),
});
export type CreateSourceInput = z.input<typeof createInput>;
const patchInput = z.object({ name: name.optional(), dateFieldId: uuid.optional(), endDateFieldId: uuid.nullable().optional(), colour: colour.optional(), showOnCalendar: z.boolean().optional(), useWholeTable: z.boolean().optional() });
export type SourcePatch = z.input<typeof patchInput>;

const SEP = " · ";

/** Full access on a live table page; returns the page. */
async function requireTableFull(user: CalendarUser, tableId: string) {
  const a = await pageAccess(user, tableId);
  if (!a?.level) throw new MeetingError("NOT_FOUND", "That table doesn't exist or you can't open it.");
  if (a.page.kind !== "database") throw new MeetingError("VALIDATION", "That page isn't a table.");
  if (a.page.deletedAt) throw new MeetingError("CONFLICT", "Restore this table from Trash first.");
  if (!atLeast(a.level, "full")) throw new MeetingError("FORBIDDEN", "You need full access to switch this table on.");
  return a.page;
}

async function propsOf(user: CalendarUser, tableId: string) {
  const hidden = await hiddenPropIds(user, tableId); // 7.6 AC-25
  return (await db.select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, config: databaseProps.config }).from(databaseProps).where(eq(databaseProps.databasePageId, tableId))).filter((p) => !hidden.has(p.id));
}

/** Checks the fields (and view) belong to the table and fit; returns the date field's name for the default label. */
async function checkFields(user: CalendarUser, v: { tableId: string; viewId?: string | null; dateFieldId: string; endDateFieldId?: string | null }) {
  const props = await propsOf(user, v.tableId);
  const date = props.find((p) => p.id === v.dateFieldId);
  if (!date || !isDateField(date)) throw new MeetingError("VALIDATION", "Pick a date field of this table.");
  if (v.endDateFieldId) {
    const end = props.find((p) => p.id === v.endDateFieldId);
    if (!end || !isDateField(end)) throw new MeetingError("VALIDATION", "Pick a date field of this table for the end.");
    if (end.id === date.id) throw new MeetingError("VALIDATION", "The end field must differ from the start field.");
    if (fieldShape(date as never).range) throw new MeetingError("VALIDATION", "A date range already has an end.");
  }
  if (v.viewId) {
    const [view] = await db.select({ ownerId: databaseViews.ownerId }).from(databaseViews).where(and(eq(databaseViews.id, v.viewId), eq(databaseViews.databasePageId, v.tableId)));
    if (!view || (view.ownerId && view.ownerId !== user.id)) throw new MeetingError("NOT_FOUND", "That saved view no longer exists.");
  }
  return date.name;
}

const isUnique = (e: unknown) => Boolean(e && typeof e === "object" && ("code" in e ? (e as { code: unknown }).code === "23505" : (e as { cause?: { code?: unknown } }).cause?.code === "23505"));
const DUPLICATE = "This table is already on the calendar with that date field.";

async function nextColour(workspaceId: string) {
  const used = await db.select({ c: calendarSources.colour }).from(calendarSources).where(and(eq(calendarSources.workspaceId, workspaceId), isNull(calendarSources.deletedAt)));
  const counts = new Map<string, number>(OPTION_COLORS.map((c) => [c, 0]));
  for (const u of used) counts.set(u.c, (counts.get(u.c) ?? 0) + 1);
  return OPTION_COLORS.filter((c) => c !== "gray").reduce((best, c) => ((counts.get(c) ?? 0) < (counts.get(best) ?? 0) ? c : best), "blue" as (typeof OPTION_COLORS)[number]);
}

export async function createCalendarSource(user: CalendarUser, raw: CreateSourceInput) {
  const v = createInput.parse(raw);
  if ((v.kind === "view") !== Boolean(v.viewId)) throw new MeetingError("VALIDATION", v.kind === "view" ? "Pick a saved view." : "A whole table has no saved view.");
  const table = await requireTableFull(user, v.tableId);
  const fieldName = await checkFields(user, v);
  let label = v.name;
  if (!label) {
    const base = `${table.title || "Untitled"}${SEP}${fieldName}`;
    label = base.slice(0, 80);
  }
  try {
    const [row] = await db
      .insert(calendarSources)
      .values({ workspaceId: user.workspaceId, kind: v.kind, tableId: v.tableId, viewId: v.viewId ?? null, dateFieldId: v.dateFieldId, endDateFieldId: v.endDateFieldId ?? null, name: label, colour: v.colour ?? (await nextColour(user.workspaceId)), createdBy: user.id, updatedBy: user.id })
      .returning({ id: calendarSources.id });
    return { id: row.id };
  } catch (e) {
    if (isUnique(e)) throw new MeetingError("CONFLICT", DUPLICATE);
    throw e;
  }
}

async function loadSource(user: CalendarUser, id: string): Promise<SourceRow> {
  const [s] = await db.select().from(calendarSources).where(and(eq(calendarSources.id, uuid.parse(id)), eq(calendarSources.workspaceId, user.workspaceId), isNull(calendarSources.deletedAt)));
  if (!s || !atLeast((await pageAccess(user, s.tableId))?.level, "view")) throw new MeetingError("NOT_FOUND", "That source no longer exists.");
  return s;
}

export async function updateCalendarSource(user: CalendarUser, id: string, raw: SourcePatch) {
  const p = patchInput.parse(raw);
  const s = await loadSource(user, id);
  await requireTableFull(user, s.tableId);
  const next = {
    dateFieldId: p.dateFieldId ?? s.dateFieldId,
    endDateFieldId: p.endDateFieldId === undefined ? s.endDateFieldId : p.endDateFieldId,
    viewId: p.useWholeTable ? null : s.viewId,
  };
  const fieldName = await checkFields(user, { tableId: s.tableId, ...next });
  const set: Partial<typeof calendarSources.$inferInsert> = { ...next, kind: next.viewId ? "view" : "table", updatedBy: user.id, updatedAt: new Date() };
  if (p.name) set.name = p.name;
  else if (p.dateFieldId && p.dateFieldId !== s.dateFieldId && s.name.includes(SEP)) set.name = `${s.name.slice(0, s.name.lastIndexOf(SEP))}${SEP}${fieldName}`.slice(0, 80);
  if (p.colour) set.colour = p.colour;
  if (p.showOnCalendar !== undefined) {
    set.showOnCalendar = p.showOnCalendar;
    if (!p.showOnCalendar && !s.pushEnabled) set.deletedAt = new Date(); // switched off and not pushing: nothing keeps the source
  }
  try {
    await db.update(calendarSources).set(set).where(eq(calendarSources.id, s.id));
  } catch (e) {
    if (isUnique(e)) throw new MeetingError("CONFLICT", DUPLICATE);
    throw e;
  }
  // A repair (new field, whole table) clears the break at once; the next read would anyway.
  const fresh = (await db.select().from(calendarSources).where(eq(calendarSources.id, s.id)))[0];
  await syncStatus(fresh, await diagnose(fresh));
  return { id: s.id };
}

/** Removes the source. Pushed events are deleted by the push loop (T9) once it sees deleted_at. */
export async function deleteCalendarSource(user: CalendarUser, id: string) {
  const s = await loadSource(user, id);
  await requireTableFull(user, s.tableId);
  await queueSourceRemoval(s.id); // T9: pushed events are deleted from Google
  await db.update(calendarSources).set({ deletedAt: new Date(), showOnCalendar: false, updatedBy: user.id, updatedAt: new Date() }).where(eq(calendarSources.id, s.id));
  await db.delete(notifications).where(eq(notifications.sourceId, `calendar-source:${s.id}`));
  return { id: s.id };
}

export type SourceListItem = {
  id: string;
  name: string;
  colour: string;
  tableId: string;
  tableName: string;
  kind: "table" | "view";
  viewId: string | null;
  dateFieldId: string;
  endDateFieldId: string | null;
  state: "ok" | "broken";
  reason: string | null;
  hidden: boolean;
  canManage: boolean;
  pushing: boolean;
  pushStatus: "off" | "backfilling" | "active" | "paused" | "error";
  pushCalendarId: string | null;
  pushTitleMode: "row_title" | "table_and_row" | "busy_only";
  /** The viewer is an Admin (push calendars are Admin-only). */
  isAdmin: boolean;
};

/** The side panel list: sources whose table the viewer can open (the name of any other is never sent). */
export async function listCalendarSources(user: CalendarUser): Promise<SourceListItem[]> {
  const rows = await db.select().from(calendarSources).where(and(eq(calendarSources.workspaceId, user.workspaceId), eq(calendarSources.showOnCalendar, true), isNull(calendarSources.deletedAt))).orderBy(asc(calendarSources.createdAt));
  if (!rows.length) return [];
  const tableIds = [...new Set(rows.map((r) => r.tableId))];
  const [levels, titles, prefs] = await Promise.all([
    levelsOf(user, tableIds),
    db.select({ id: pages.id, title: pages.title }).from(pages).where(inArray(pages.id, tableIds)),
    db.select({ hidden: calendarPrefs.hiddenSourceIds }).from(calendarPrefs).where(eq(calendarPrefs.userId, user.id)),
  ]);
  const hidden = new Set(prefs[0]?.hidden ?? []);
  const title = new Map(titles.map((t) => [t.id, t.title]));
  return rows
    .filter((r) => atLeast(levels.get(r.tableId), "view"))
    .map((r) => ({
      id: r.id,
      name: r.name,
      colour: r.colour,
      tableId: r.tableId,
      tableName: title.get(r.tableId) || "Untitled",
      kind: r.kind,
      viewId: r.viewId,
      dateFieldId: r.dateFieldId,
      endDateFieldId: r.endDateFieldId,
      state: r.status,
      reason: r.statusReason,
      hidden: hidden.has(r.id),
      canManage: atLeast(levels.get(r.tableId), "full"),
      pushing: r.pushEnabled,
      pushStatus: r.pushStatus,
      pushCalendarId: r.pushCalendarId,
      pushTitleMode: r.pushTitleMode,
      isAdmin: user.role === "admin" || user.role === "owner",
    }));
}

/** "Hide for me": only my own calendar_prefs row changes. */
export async function setSourceHidden(user: CalendarUser, id: string, hide: boolean) {
  const s = await loadSource(user, id);
  const [cur] = await db.select({ hidden: calendarPrefs.hiddenSourceIds }).from(calendarPrefs).where(eq(calendarPrefs.userId, user.id));
  const set = new Set(cur?.hidden ?? []);
  if (hide) set.add(s.id);
  else set.delete(s.id);
  const hiddenSourceIds = [...set];
  await db.insert(calendarPrefs).values({ workspaceId: user.workspaceId, userId: user.id, hiddenSourceIds }).onConflictDoUpdate({ target: calendarPrefs.userId, set: { hiddenSourceIds, updatedAt: new Date() } });
  return { hidden: hide };
}

export type DateTable = {
  tableId: string;
  name: string;
  teamspace: string | null;
  rows: number;
  fields: { id: string; name: string; time: boolean; range: boolean; formula: boolean }[];
  views: { id: string; name: string; personal: boolean }[];
};

/** Tables with a date field the viewer may switch on (Full access), by name search. */
export async function listDateTables(user: CalendarUser, query?: string): Promise<DateTable[]> {
  const q = z.string().trim().max(100).optional().parse(query);
  const tables = await db
    .select({ id: pages.id, title: pages.title, teamspace: teamspaces.name })
    .from(pages)
    .leftJoin(teamspaces, eq(teamspaces.id, pages.teamspaceId))
    .where(and(eq(pages.workspaceId, user.workspaceId), eq(pages.kind, "database"), isNull(pages.deletedAt), q ? ilike(pages.title, `%${q.replace(/[%_\\]/g, "\\$&")}%`) : undefined))
    .orderBy(asc(pages.title))
    .limit(300);
  if (!tables.length) return [];
  const levels = await levelsOf(user, tables.map((t) => t.id));
  const mine = tables.filter((t) => atLeast(levels.get(t.id), "full"));
  if (!mine.length) return [];
  const ids = mine.map((t) => t.id);
  const hidden = await hiddenPropIds(user);
  const [props, views, counts] = await Promise.all([
    db.select({ id: databaseProps.id, tableId: databaseProps.databasePageId, name: databaseProps.name, type: databaseProps.type, config: databaseProps.config }).from(databaseProps).where(and(inArray(databaseProps.databasePageId, ids), inArray(databaseProps.type, ["date", "formula"]))).orderBy(sql`${databaseProps.position} collate "C"`),
    db.select({ id: databaseViews.id, tableId: databaseViews.databasePageId, name: databaseViews.name, ownerId: databaseViews.ownerId }).from(databaseViews).where(and(inArray(databaseViews.databasePageId, ids), or(isNull(databaseViews.ownerId), eq(databaseViews.ownerId, user.id)))).orderBy(sql`${databaseViews.position} collate "C"`),
    db.select({ id: pages.parentId, n: sql<number>`count(*)::int` }).from(pages).where(and(inArray(pages.parentId, ids), isNull(pages.deletedAt))).groupBy(pages.parentId),
  ]);
  const count = new Map(counts.map((c) => [c.id, c.n]));
  return mine
    .map((t) => ({
      tableId: t.id,
      name: t.title || "Untitled",
      teamspace: t.teamspace,
      rows: count.get(t.id) ?? 0,
      fields: props.filter((p) => p.tableId === t.id && !hidden.has(p.id)).map((p) => ({ id: p.id, name: p.name, time: fieldShape(p as never).canTime, range: fieldShape(p as never).range, formula: p.type === "formula" })),
      views: views.filter((v) => v.tableId === t.id).map((v) => ({ id: v.id, name: v.name, personal: Boolean(v.ownerId) })),
    }))
    .filter((t) => t.fields.length);
}

/** "112 rows, 14 without a date" for the dialog (CA-12 count only). Rows the viewer can open, with the view's filter if one is chosen. */
export async function countRowsWithoutDate(user: CalendarUser, input: { tableId: string; dateFieldId: string; viewId?: string | null }) {
  const v = z.object({ tableId: uuid, dateFieldId: uuid, viewId: uuid.nullish() }).parse(input);
  await requireTableFull(user, v.tableId);
  await checkFields(user, v);
  const fake = { id: "", workspaceId: user.workspaceId, kind: v.viewId ? "view" : "table", tableId: v.tableId, viewId: v.viewId ?? null, dateFieldId: v.dateFieldId, endDateFieldId: null } as SourceRow;
  const r = await readSourceRows(user, fake);
  return { total: r.rows.length + r.undated, withoutDate: r.undated };
}

/** For src/server/prop-impact.ts: labels of the live sources that use this column (start or end), for the warning before a delete or retype. */
export async function listCalendarSyncsForField(fieldId: string): Promise<string[]> {
  const rows = await db
    .select({ name: calendarSources.name })
    .from(calendarSources)
    .where(and(isNull(calendarSources.deletedAt), or(eq(calendarSources.dateFieldId, fieldId), eq(calendarSources.endDateFieldId, fieldId))));
  return rows.map((r) => r.name);
}

export type TaskSource = { sourceId: string; name: string; colour: string; tableName: string };

/** Switched-on sources the person can add rows to (Edit on the table): the choices for their Task table. */
export async function listTaskSources(user: CalendarUser): Promise<TaskSource[]> {
  const all = (await listCalendarSources(user)).filter((s) => s.state === "ok" && !s.hidden);
  if (!all.length) return [];
  const levels = await levelsOf(user, [...new Set(all.map((s) => s.tableId))]);
  return all.filter((s) => atLeast(levels.get(s.tableId), "edit")).map((s) => ({ sourceId: s.id, name: s.name, colour: s.colour, tableName: s.tableName }));
}

/** The person's Task table (decision 21) and what they can pick from. `sourceId` is null when none is set or it is no longer allowed. */
export async function getTaskTable(user: CalendarUser): Promise<{ sourceId: string | null; choices: TaskSource[]; tables: TaskTableChoice[] }> {
  const [choices, [p], dated] = await Promise.all([listTaskSources(user), db.select({ id: calendarPrefs.taskSourceId }).from(calendarPrefs).where(eq(calendarPrefs.userId, user.id)), listDateTables(user)]);
  // Dated tables not on the calendar yet can be picked too: choosing one switches it on with its first plain date field.
  const on = new Set(choices.map((c) => c.tableName));
  const tables = dated.flatMap((t) => {
    const f = t.fields.find((x) => !x.formula && !x.range) ?? t.fields.find((x) => !x.formula);
    return f && !on.has(t.name) ? [{ tableId: t.tableId, dateFieldId: f.id, name: t.name, teamspace: t.teamspace }] : [];
  }).sort((a, b) => Number(a.name === "Untitled") - Number(b.name === "Untitled")); // named tables first
  return { sourceId: choices.some((c) => c.sourceId === p?.id) ? p!.id : null, choices, tables };
}

export type TaskTableChoice = { tableId: string; dateFieldId: string; name: string; teamspace: string | null };

/** Saves the person's Task table. Re-checks it is still a source they can add rows to. */
export async function setTaskTable(user: CalendarUser, input: unknown) {
  let sourceId: string | null;
  const pick = z.object({ tableId: z.uuid(), dateFieldId: z.uuid() }).safeParse(input);
  if (pick.success) {
    // A table not on the calendar yet: switch it on (Full access, checked there), or reuse it if it already is with that field.
    const [had] = await db.select({ id: calendarSources.id }).from(calendarSources).where(and(eq(calendarSources.workspaceId, user.workspaceId), eq(calendarSources.tableId, pick.data.tableId), eq(calendarSources.dateFieldId, pick.data.dateFieldId), isNull(calendarSources.viewId), isNull(calendarSources.deletedAt)));
    sourceId = had?.id ?? (await createCalendarSource(user, { kind: "table", tableId: pick.data.tableId, dateFieldId: pick.data.dateFieldId } as CreateSourceInput)).id;
  } else sourceId = z.uuid().nullable().parse(input);
  if (sourceId && !(await listTaskSources(user)).some((c) => c.sourceId === sourceId)) throw new MeetingError("FORBIDDEN", "Pick a table you can add rows to.");
  await db.insert(calendarPrefs).values({ workspaceId: user.workspaceId, userId: user.id, taskSourceId: sourceId }).onConflictDoUpdate({ target: calendarPrefs.userId, set: { taskSourceId: sourceId, updatedAt: new Date() } });
  return getTaskTable(user);
}
