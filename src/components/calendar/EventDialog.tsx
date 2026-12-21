"use client";
import type { NewItemDraft } from "@/lib/calendar/contracts";

/** New event dialog with guests, Meet, repeat and Find a time (PBS-7.4.4, task T8). Stub until T8. */
export function EventDialog(_: { draft: NewItemDraft | null; timeZone: string; onClose: () => void; onSaved: () => void }) {
  return null;
}
