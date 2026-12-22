"use client";
import { useCallback } from "react";
import { useUndo } from "@/components/ui/UndoStatus";
import { moveRowDate } from "@/server/calendar-row-actions";
import type { CalendarItemData } from "./CalendarItem";
import type { MovedItem } from "./CalendarGrid";

const UNDO_MS = 8000;
const label = (iso: string, allDay: boolean, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", allDay ? { day: "numeric", month: "short", timeZone: "UTC" } : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone }).format(new Date(allDay ? `${iso.slice(0, 10)}T00:00:00Z` : iso));

/**
 * Drag and resize of table items (PBS-7.4.3). `drag(m)` goes to CalendarGrid's onItemMove and onItemResize: the grid has already drawn the
 * item in its new place, so this saves it, springs it back with the reason on failure and offers Undo for 8 seconds. Render
 * <UndoStatus toast status={status} /> once on the page. `onChanged` refetches the range (the saved times replace the guess).
 */
export function useRowDrag({ items, timeZone, onChanged, say, onUndatedChanged }: { items: CalendarItemData[]; timeZone: string; onChanged: () => void; say?: (text: string, undo?: () => void) => void; onUndatedChanged?: () => void }) {
  // A page that also drags events passes its own `say`, so rows and events share one toast.
  const own = useUndo(UNDO_MS);
  const { status } = own;
  const show = say ?? own.show;
  const drag = useCallback(
    async (m: MovedItem) => {
      const item = items.find((i) => i.id === m.id);
      if (item?.ref?.type !== "row") return;
      const ref = { sourceId: item.ref.sourceId, rowId: item.ref.rowId };
      const previous = { start: item.start, end: item.end ?? null, allDay: item.allDay };
      const r = await moveRowDate(ref, { start: m.start, end: m.end, allDay: m.allDay, previous });
      if (!r.ok) {
        m.revert();
        show(r.error);
        onChanged(); // a stale or deleted row: show the true state
        return;
      }
      onChanged();
      const saved = { start: r.data.start, end: r.data.end ?? null, allDay: r.data.allDay };
      show(`Moved to ${label(saved.start, saved.allDay, timeZone)}`, async () => {
        const back = await moveRowDate(ref, { ...previous, previous: saved });
        show(back.ok ? "Moved back" : back.error);
        onChanged();
      });
    },
    [items, timeZone, onChanged, show],
  );
  /** CA-12: a row from the Undated panel dropped on the grid. `previous` is empty; Undo clears the date again. */
  const dropUndated = useCallback(
    async (ref: { sourceId: string; rowId: string }, at: { start: string; allDay: boolean }) => {
      const none = { start: "", end: null, allDay: true };
      const r = await moveRowDate(ref, { start: at.start, end: null, allDay: at.allDay, previous: none });
      onUndatedChanged?.();
      if (!r.ok) {
        show(r.error);
        return;
      }
      onChanged();
      const saved = { start: r.data.start, end: r.data.end ?? null, allDay: r.data.allDay };
      show(`Dated ${label(saved.start, saved.allDay, timeZone)}`, async () => {
        const back = await moveRowDate(ref, { start: "", end: null, allDay: true, previous: saved });
        show(back.ok ? "Date removed" : back.error);
        onChanged();
        onUndatedChanged?.();
      });
    },
    [timeZone, onChanged, onUndatedChanged, show],
  );
  return { drag, dropUndated, status };
}
