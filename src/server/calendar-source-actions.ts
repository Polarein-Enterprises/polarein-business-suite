"use server";
import { calendarAction } from "./calendar/action";
import {
  countRowsWithoutDate as countUndated,
  createCalendarSource as create,
  deleteCalendarSource as remove,
  listCalendarSources as list,
  listDateTables as tables,
  mapApp,
  setSourceHidden as hide,
  updateCalendarSource as update,
  type CreateSourceInput,
  type SourcePatch,
} from "./calendar/sources";

/** Tables with a date field the person has Full access on, by name (the "+ Add table" dialog). */
export async function listDateTables(query?: string) {
  return calendarAction((u) => mapApp(() => tables(u, query)));
}
export async function countRowsWithoutDate(input: { tableId: string; dateFieldId: string; viewId?: string | null }) {
  return calendarAction((u) => mapApp(() => countUndated(u, input)));
}
/** Full access on the table page. A second source with the same table, field and view is a CONFLICT. */
export async function createCalendarSource(input: CreateSourceInput) {
  return calendarAction((u) => mapApp(() => create(u, input)));
}
export async function updateCalendarSource(sourceId: string, patch: SourcePatch) {
  return calendarAction((u) => mapApp(() => update(u, sourceId, patch)));
}
export async function deleteCalendarSource(sourceId: string) {
  return calendarAction((u) => mapApp(() => remove(u, sourceId)));
}
/** The side panel's list: only sources whose table the person can open. */
export async function listCalendarSources() {
  return calendarAction((u) => mapApp(() => list(u)));
}
/** "Hide for me" checkbox. */
export async function setSourceHidden(sourceId: string, hidden: boolean) {
  return calendarAction((u) => mapApp(() => hide(u, sourceId, hidden)));
}
