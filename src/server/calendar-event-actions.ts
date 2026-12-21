"use server";
import type { MoveInput, NewItemDraft } from "@/lib/calendar/contracts";
import { calendarAction } from "./calendar/action";
import { MeetingError } from "./meetings/core";

const notYet = () => calendarAction(async () => { throw new MeetingError("FORBIDDEN", "Editing Google events isn't ready yet."); });

/** Drag or resize of a Google event; "this" or "all" for a repeating one (decision Q4, task T8). Stub until T8. */
export async function moveCalendarEvent(_ref: { calendarId: string; eventId: string }, _move: MoveInput, _scope: "this" | "all") {
  return notYet();
}

/** Quick create and typed quick-add create an event through this (task T8). Stub until T8. */
export async function createQuickEvent(_draft: NewItemDraft) {
  return notYet();
}
