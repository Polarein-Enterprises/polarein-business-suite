"use client";
import type { NewItemDraft } from "@/lib/calendar/contracts";

/** Empty-slot popover: Event | Meeting | Task, title, time; "More options" opens EventDialog (decision 3, task T8). Stub until T8. */
export function QuickCreate(_: { draft: NewItemDraft | null; anchor: { x: number; y: number } | null; timeZone: string; onClose: () => void; onSaved: () => void; onMore: (d: NewItemDraft) => void }) {
  return null;
}
