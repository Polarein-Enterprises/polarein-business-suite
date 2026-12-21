"use client";
import type { ItemRef } from "@/lib/calendar/contracts";

/** Detail drawer for a Google event: read, Edit, Delete, Join (PBS-7.4.4, task T8). Stub until T8. */
export function EventDrawer(_: { item: Extract<ItemRef, { type: "event" }> | null; timeZone: string; onClose: () => void; onChanged: () => void }) {
  return null;
}
