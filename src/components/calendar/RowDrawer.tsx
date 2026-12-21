"use client";
import type { ItemRef } from "@/lib/calendar/contracts";

/** Row peek with "Change date" for a table item (PBS-7.4.3, task T7). Stub until T7. */
export function RowDrawer(_: { item: Extract<ItemRef, { type: "row" }> | null; timeZone: string; onClose: () => void; onChanged: () => void }) {
  return null;
}
