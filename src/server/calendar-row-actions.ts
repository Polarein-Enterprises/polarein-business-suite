"use server";
import { z } from "zod";
import type { MoveInput } from "@/lib/calendar/contracts";
import { calendarAction } from "./calendar/action";
import { addTaskRow as addTask, moveRowDate as move, openRowFromCalendar as open } from "./calendar/move-row";
import { listUndatedRows as undated } from "./calendar/rows";
import { getTaskTable as taskTable, mapApp, setTaskTable as setTable } from "./calendar/sources";

/** Drag, resize, "Change date" and Undo of a table item (PBS-7.4.3, task T7). Edit access on the row; CONFLICT when `previous` is stale. */
export async function moveRowDate(ref: { sourceId: string; rowId: string }, moveInput: MoveInput) {
  return calendarAction((user) => mapApp(() => move(user, z.object({ sourceId: z.uuid(), rowId: z.uuid() }).parse(ref), moveInput)));
}

/** Quick-create Task tab: a row with a title and a date in the person's own Task table (calendar settings). */
export async function addTaskRow(input: { title: string; date: string }) {
  const v = z.object({ title: z.string().max(500), date: z.string().max(10) }).parse(input);
  return calendarAction((user) => mapApp(() => addTask(user, v.title, v.date)));
}

/** The person's Task table and the tables they can pick from. */
export async function getTaskTable() {
  return calendarAction((user) => mapApp(() => taskTable(user)));
}

/** A source id, or a dated table not on the calendar yet (it is switched on with that date field). */
export async function setTaskTable(sourceId: string | null | { tableId: string; dateFieldId: string }) {
  return calendarAction((user) => mapApp(() => setTable(user, sourceId)));
}

/** The row peek's data for a table item: the row, its columns and people, whether the person may edit it, and the date field's shape. */
export async function openRowFromCalendar(ref: { sourceId: string; rowId: string }) {
  return calendarAction((user) => mapApp(() => open(user, z.object({ sourceId: z.uuid(), rowId: z.uuid() }).parse(ref))));
}

/** CA-12: one source's rows without a date, 50 at a time from `offset`, newest first, optionally filtered by title. */
export async function listUndatedRows(input: { sourceId: string; offset?: number; query?: string }) {
  return calendarAction((user) => mapApp(() => undated(user, input)));
}
