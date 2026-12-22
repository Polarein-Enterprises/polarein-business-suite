"use server";
import { z } from "zod";
import type { MoveInput } from "@/lib/calendar/contracts";
import { calendarAction } from "./calendar/action";
import { addTaskRow as addTask, moveRowDate as move, openRowFromCalendar as open } from "./calendar/move-row";
import { listTaskSources as taskSources, mapApp } from "./calendar/sources";

/** Drag, resize, "Change date" and Undo of a table item (PBS-7.4.3, task T7). Edit access on the row; CONFLICT when `previous` is stale. */
export async function moveRowDate(ref: { sourceId: string; rowId: string }, moveInput: MoveInput) {
  return calendarAction((user) => mapApp(() => move(user, z.object({ sourceId: z.uuid(), rowId: z.uuid() }).parse(ref), moveInput)));
}

const addTaskNow = (v: { sourceId: string; title: string; date: string }) => calendarAction((user) => mapApp(() => addTask(user, v.sourceId, v.title, v.date)));

/** Quick-create Task tab: a row with a title and a date in a switched-on table the person can add rows to. Takes one object (T8's QuickCreate) or the three values. */
export async function addTaskRow(a: string | { sourceId: string; title: string; date: string }, title?: string, date?: string) {
  return addTaskNow(typeof a === "string" ? { sourceId: a, title: title ?? "", date: date ?? "" } : a);
}

/** The tables the Task tab offers, last used first. */
export async function listTaskSources() {
  return calendarAction((user) => mapApp(() => taskSources(user)));
}

/** The row peek's data for a table item: the row, its columns and people, whether the person may edit it, and the date field's shape. */
export async function openRowFromCalendar(ref: { sourceId: string; rowId: string }) {
  return calendarAction((user) => mapApp(() => open(user, z.object({ sourceId: z.uuid(), rowId: z.uuid() }).parse(ref))));
}
