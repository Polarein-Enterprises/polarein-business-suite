"use client";

/*
 * Drag, resize and "Change date" of a Google event (decision Q4). Calls moveCalendarEvent; a repeating event first asks This or
 * All (the page renders <ScopeDialog open={pending !== null} onChoose={choose} onCancel={cancel} />); success says "Event moved"
 * with Undo, failure puts the item back and shows the reason. `say` is useUndo().show.
 */
import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import type { ItemRef, MoveInput } from "@/lib/calendar/contracts";
import { moveCalendarEvent } from "@/server/calendar-event-actions";

type EventRef = Extract<ItemRef, { type: "event" }>;
type Pending = { ref: EventRef; move: MoveInput; revert: () => void };

export function useEventDrag({ say, onChanged }: { say: (text: string, undo?: () => void) => void; onChanged: () => void }) {
  const t = useTranslations("calendar.drag");
  const [pending, setPending] = useState<Pending | null>(null);

  const apply = useCallback(
    async (ref: EventRef, move: MoveInput, scope: "this" | "all", revert: () => void) => {
      const r = await moveCalendarEvent({ calendarId: ref.calendarId, eventId: ref.eventId }, move, scope);
      if (!r.ok) {
        revert();
        say(r.error);
        if (r.code === "CONFLICT") onChanged(); // show what Google has now
        return;
      }
      onChanged();
      const back: MoveInput = { ...move.previous, previous: { start: move.start, end: move.end, allDay: move.allDay } };
      say(t("eventMoved"), async () => {
        const u = await moveCalendarEvent({ calendarId: ref.calendarId, eventId: ref.eventId }, back, scope);
        if (!u.ok) say(u.error);
        onChanged();
      });
    },
    [say, onChanged, t],
  );

  const run = useCallback(
    (ref: EventRef, move: MoveInput, revert: () => void) => {
      if (ref.recurring) return setPending({ ref, move, revert });
      void apply(ref, move, "this", revert);
    },
    [apply],
  );
  const choose = useCallback(
    (scope: "this" | "all") => {
      if (!pending) return;
      const p = pending;
      setPending(null);
      void apply(p.ref, p.move, scope, p.revert);
    },
    [pending, apply],
  );
  const cancel = useCallback(() => {
    pending?.revert();
    setPending(null);
  }, [pending]);

  return { run, pending, choose, cancel };
}
