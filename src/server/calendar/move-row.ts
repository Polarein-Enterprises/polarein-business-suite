import "server-only";
/*
 * 7.4 CA-3: change a table row's date from the calendar (drag, resize, "Change date", Undo) and add a row from an empty slot.
 * It does what setCell does (check Edit on the row, clean the value, one UPDATE, recompute formulas, stamp the editor) but for one or two
 * fields in ONE transaction, with the row locked so two movers can't both win: the second sees CONFLICT and the true date.
 */
import { generateKeyBetween } from "fractional-indexing";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { atLeast } from "@/lib/access";
import type { MoveInput } from "@/lib/calendar/contracts";
import { matchesPrevious, MoveError, planMove, spanToItem, wallOf, type ItemTimes, type Span } from "@/lib/calendar/move";
import { cleanValue, type Prop } from "@/lib/db-props";
import { joinDate } from "@/lib/props/registry";
import { db, schema } from "../db";
import { getProps, workspacePeople } from "../databases";
import { hiddenPropIds, stripValues, withoutHidden } from "../hidden-props";
import { withReadValues } from "../relations";
import type { TableRow } from "../views";
import { workspaceMeta, MeetingError } from "../meetings/core";
import { lastSiblingPosition, pageAccess } from "../pages";
import { lockRows, nextRowNumbers, recompute, sameTypes } from "../table-engine";
import type { CalendarUser } from "./action";
import { calendarZone } from "./page-gate";
import { getTaskTable } from "./sources";
import { diagnose, fieldShape, spanOfRow, syncStatus } from "./rows";
import { homeUnder } from "../page-tree";

const { pages, calendarSources, users } = schema;
const uuid = z.uuid();

const iso = z.string().min(10).max(40);
const point = z.object({ start: iso.or(z.literal("")), end: iso.nullable(), allDay: z.boolean() });
const moveSchema = z.object({ start: iso.or(z.literal("")), end: iso.nullable(), allDay: z.boolean(), previous: point });

const touch = (user: CalendarUser) => ({ lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() });
const fail = (code: MeetingError["code"], message: string): never => {
  throw new MeetingError(code, message);
};
const dayLabel = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

async function liveSource(user: CalendarUser, sourceId: string) {
  const [s] = await db.select().from(calendarSources).where(and(eq(calendarSources.id, uuid.parse(sourceId)), eq(calendarSources.workspaceId, user.workspaceId), isNull(calendarSources.deletedAt)));
  if (!s) return fail("NOT_FOUND", "That source no longer exists.");
  const reason = await diagnose(s);
  await syncStatus(s, reason);
  if (reason) return fail("VALIDATION", `${reason}. Fix the source first.`);
  return s;
}

/** Moves or resizes one item. Returns the saved times as the grid draws them (the client replaces its own guess). */
export async function moveRowDate(user: CalendarUser, ref: { sourceId: string; rowId: string }, rawMove: MoveInput): Promise<ItemTimes> {
  const move = moveSchema.parse(rawMove);
  const rowId = uuid.parse(ref.rowId);
  const s = await liveSource(user, ref.sourceId);
  const a = await pageAccess(user, rowId);
  if (!a?.level || a.page.deletedAt || a.page.parentId !== s.tableId) return fail("NOT_FOUND", "This row was deleted.");
  if (!atLeast(a.level, "edit")) return fail("FORBIDDEN", "You can view this row but not change it.");
  const props = (await getProps(s.tableId)) as Prop[];
  // 7.6 AC-25: a date column hidden from this person can't be read or moved by them.
  const hidden = await hiddenPropIds(user, s.tableId);
  if (hidden.has(s.dateFieldId) || (s.endDateFieldId && hidden.has(s.endDateFieldId))) return fail("NOT_FOUND", "This row was deleted.");
  const date = props.find((p) => p.id === s.dateFieldId)!;
  const endField = props.find((p) => p.id === s.endDateFieldId) ?? null;
  if (date.type !== "date") return fail("FORBIDDEN", "This date is calculated.");
  if (endField && endField.type !== "date") return fail("FORBIDDEN", "This date is calculated.");
  const [table] = await db.select().from(pages).where(eq(pages.id, s.tableId));
  if (!table || table.deletedAt) return fail("CONFLICT", "Restore this table from Trash to edit it.");
  const shape = fieldShape(date);
  const [wsTz, viewTz] = await Promise.all([workspaceMeta(user.workspaceId).then((m) => m.timeZone), calendarZone(user)]);
  const hasEnd = shape.range || Boolean(endField);

  const saved = await db.transaction(async (tx) => {
    await lockRows(tx, user.workspaceId); // before the row is locked (the rule at lockRows)
    await sameTypes(tx, [date, ...(endField ? [endField] : [])]);
    const [row] = await tx.select({ props: pages.props, computed: pages.computed, deletedAt: pages.deletedAt, editedBy: pages.lastEditedBy }).from(pages).where(eq(pages.id, rowId)).for("update");
    if (!row || row.deletedAt) return fail("NOT_FOUND", "This row was deleted.");
    const current = spanOfRow({ props: row.props ?? {}, computed: row.computed ?? {} }, date, endField);
    const noPrevious = move.previous.start === "";
    if (current && !noPrevious && !matchesPrevious(spanToItem(current, wsTz, viewTz), move.previous)) {
      const [who] = row.editedBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, row.editedBy)) : [];
      const t = spanToItem(current, wsTz, viewTz);
      return fail("CONFLICT", `${who?.name ?? "Someone"} moved this to ${dayLabel(t.start)} just now.`);
    }
    if (!current && !noPrevious) return fail("CONFLICT", "Someone cleared this date just now.");
    if (current && noPrevious) {
      const [who] = row.editedBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, row.editedBy)) : [];
      return fail("CONFLICT", `${who?.name ?? "Someone"} dated this to ${dayLabel(spanToItem(current, wsTz, viewTz).start)} just now.`);
    }
    // CA-12 Undo of a drop from the Undated panel: an empty start clears the date again (previous must still match).
    if (move.start === "") {
      if (!current) return fail("CONFLICT", "Someone cleared this date just now.");
      const wipe: [Prop, unknown][] = endField ? [[date, null], [endField, null]] : [[date, null]];
      let expr = sql`coalesce(${pages.props}, '{}'::jsonb)`;
      for (const [p] of wipe) expr = sql`(${expr}) - ${p.id}::text`;
      await tx.update(pages).set({ props: expr, ...touch(user) }).where(eq(pages.id, rowId));
      await recompute(tx, table, [rowId], wipe.map(([p]) => p.id));
      return { start: "", end: undefined, allDay: true };
    }
    let next;
    try {
      next = current ? planMove(current, move, { wsTz, canTime: shape.canTime, hasEnd }) : firstDate(move, wsTz, shape.canTime);
    } catch (e) {
      if (e instanceof MoveError) return fail(e.code, e.message);
      throw e;
    }
    const writes: [Prop, unknown][] = [[date, shape.range && next.end ? joinDate(next.start, next.end) : next.start]];
    if (endField) writes.push([endField, endValue(spanOfRow({ props: row.props ?? {}, computed: {} }, endField), current, next)]);
    const patch: Record<string, unknown> = {};
    for (const [prop, value] of writes) {
      try {
        // A field that holds dates only never stores a time (an end field next to a timed start, for one).
        const v = typeof value === "string" && !fieldShape(prop).canTime ? value.split("/").map((x) => x.slice(0, 10)).join("/") : value;
        patch[prop.id] = cleanValue(prop, v);
      } catch (e) {
        return fail("VALIDATION", (e as Error).message);
      }
    }
    // jsonb || jsonb for the set values, minus the cleared ones, in the same statement as setCell's.
    const cleared = Object.entries(patch).filter(([, v]) => v === null).map(([k]) => k);
    const setNow = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null));
    let expr = sql`coalesce(${pages.props}, '{}'::jsonb) || ${JSON.stringify(setNow)}::jsonb`;
    for (const k of cleared) expr = sql`(${expr}) - ${k}::text`;
    await tx.update(pages).set({ props: expr, ...touch(user) }).where(eq(pages.id, rowId));
    await recompute(tx, table, [rowId], writes.map(([p]) => p.id));
    return spanToItem(next, wsTz, viewTz);
  });
  (await import("../analytics")).recordEdit(user.id, rowId);
  return saved;
}

/** What the end column gets. One holding a range keeps its first day, moved as far as the row's start moved (R39-4). */
function endValue(held: { start: string; end: string | null } | null, current: Span | null, next: Span): string | null {
  if (!next.end || !current || !held?.end) return next.end;
  const moved = Date.parse(`${next.start.slice(0, 10)}T00:00:00Z`) - Date.parse(`${current.start.slice(0, 10)}T00:00:00Z`);
  const day = new Date(Date.parse(`${held.start.slice(0, 10)}T00:00:00Z`) + moved).toISOString().slice(0, 10);
  if (day >= next.end.slice(0, 10)) return next.end;
  const time = held.start.slice(10);
  return joinDate(`${day}${time}`, time ? `${next.end.slice(0, 10)}${next.end.slice(10) || time}` : next.end.slice(0, 10));
}

/** An undated row dropped on a day gets that day (and the time, when the field holds one and the drop has one). */
function firstDate(move: MoveInput, wsTz: string, canTime: boolean): Span {
  if (move.allDay) return { start: move.start.slice(0, 10), end: null };
  if (!canTime) throw new MoveError("VALIDATION", "This field holds dates only.");
  return { start: wallOf(move.start, wsTz), end: null };
}

/** Quick-create Task tab: a new row in the person's own Task table (decision 21), title and date only. Needs Edit on the table. */
export async function addTaskRow(user: CalendarUser, titleRaw: string, dateRaw: string) {
  const v = z.object({ title: z.string().trim().min(1, "Give the task a title.").max(500), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.") }).parse({ title: titleRaw, date: dateRaw });
  if (Number.isNaN(Date.parse(`${v.date}T00:00:00Z`)) || new Date(`${v.date}T00:00:00Z`).toISOString().slice(0, 10) !== v.date) return fail("VALIDATION", "Pick a valid date.");
  const sourceId = (await getTaskTable(user)).sourceId;
  if (!sourceId) return fail("VALIDATION", "Choose your Task table in the calendar settings.");
  const s = await liveSource(user, sourceId);
  const a = await pageAccess(user, s.tableId);
  if (!a?.level) return fail("NOT_FOUND", "That table doesn't exist or you can't open it.");
  if (!atLeast(a.level, "edit")) return fail("FORBIDDEN", "You can't add rows to this table.");
  const props = (await getProps(s.tableId)) as Prop[];
  const hiddenHere = await hiddenPropIds(user, s.tableId);
  if (hiddenHere.has(s.dateFieldId)) return fail("NOT_FOUND", "That table doesn't exist or you can't open it.");
  const date = props.find((p) => p.id === s.dateFieldId)!;
  if (date.type !== "date") return fail("VALIDATION", "This source's date is calculated; pick another table.");
  const database = a.page;
  const position = generateKeyBetween(await lastSiblingPosition(database, database.id), null);
  const rowId = await db.transaction(async (tx) => {
    await lockRows(tx, user.workspaceId);
    const [rowNumber] = await nextRowNumbers(tx, database.id, 1);
    const [row] = await tx
      .insert(pages)
      .values({ workspaceId: user.workspaceId, ...(await homeUnder(tx, database.id, database)), parentId: database.id, title: v.title, props: { [date.id]: v.date }, position, rowNumber, createdBy: user.id, ...touch(user) })
      .returning({ id: pages.id });
    await recompute(tx, database, [row.id]);
    return row.id;
  });
  return { rowId, ref: { type: "row" as const, sourceId: s.id, tableId: s.tableId, rowId, hasEnd: fieldShape(date).range || Boolean(s.endDateFieldId) } };
}

/** Everything RowPeek needs for one row, read through the viewer's own access (nothing for a row they can't open). */
export async function openRowFromCalendar(user: CalendarUser, ref: { sourceId: string; rowId: string }) {
  const s = await liveSource(user, ref.sourceId);
  const a = await pageAccess(user, uuid.parse(ref.rowId));
  if (!a?.level || a.page.deletedAt || a.page.parentId !== s.tableId) return fail("NOT_FOUND", "This row was deleted.");
  const [allProps, people, hidden] = await Promise.all([getProps(s.tableId), workspacePeople(user), hiddenPropIds(user, s.tableId)]);
  if (hidden.has(s.dateFieldId) || (s.endDateFieldId && hidden.has(s.endDateFieldId))) return fail("NOT_FOUND", "This row was deleted.");
  const props = withoutHidden(allProps, hidden);
  const p = a.page;
  const stored: TableRow = {
    id: p.id,
    title: p.title,
    iconEmoji: p.iconEmoji,
    props: stripValues(p.props ?? {}, hidden),
    computed: stripValues(p.computed ?? {}, hidden),
    meta: { createdAt: p.createdAt.toISOString(), createdBy: p.createdBy, editedAt: p.lastEditedAt?.toISOString() ?? null, editedBy: p.lastEditedBy, number: p.rowNumber },
  } as TableRow;
  const [row] = await withReadValues(user, s.tableId, [stored], props, people);
  const date = props.find((x) => x.id === s.dateFieldId)!;
  const end = props.find((x) => x.id === s.endDateFieldId) ?? null;
  const shape = fieldShape(date);
  const [wsTz, viewTz] = await Promise.all([workspaceMeta(user.workspaceId).then((m) => m.timeZone), calendarZone(user)]);
  return {
    row,
    props,
    people,
    canEdit: atLeast(a.level, "edit"),
    /** Why the date can't be changed, when it can't. */
    locked: date.type !== "date" || (end && end.type !== "date") ? "This date is calculated." : null,
    wsTz,
    viewTz,
    /** The item as the grid has it now, for `previous` of the next move. */
    current: (() => {
      const span = spanOfRow(row, date, end);
      return span ? spanToItem(span, wsTz, viewTz) : { start: "", end: undefined, allDay: true };
    })(),
    field: { time: shape.canTime, range: shape.range, hasEnd: shape.range || Boolean(end), value: (row.props[date.id] as string | undefined) ?? null, endValue: end ? ((row.props[end.id] as string | undefined) ?? null) : null },
  };
}
