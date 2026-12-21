"use server";
import type { MoveInput } from "@/lib/calendar/contracts";
import { calendarAction } from "./calendar/action";
import { MeetingError } from "./meetings/core";

/** Drag, resize or "Change date" of a table item (PBS-7.4.3, task T7). Stub until T7. */
export async function moveRowDate(_ref: { sourceId: string; rowId: string }, _move: MoveInput) {
  return calendarAction(async () => {
    throw new MeetingError("FORBIDDEN", "Moving table items isn't ready yet.");
  });
}
