/*
 * 7.4 Calendar: the shapes shared between tasks built in parallel (T1–T13). Change a shape here only with every user of it.
 * Times are ISO strings: an instant with offset for timed items, "YYYY-MM-DD" for all-day (end exclusive, Google's rule).
 */

/** Which record an item on the grid stands for. */
export type ItemRef =
  | { type: "event"; calendarId: string; eventId: string; recurring: boolean } // google_calendars.id, calendar_events.id
  | { type: "meeting"; meetingId: string }
  | { type: "row"; sourceId: string; tableId: string; rowId: string; hasEnd: boolean }
  | { type: "busy" };

export type Range = { from: string; to: string }; // instants, to exclusive, at most RANGE_MAX_DAYS apart

/** A drag, resize or "Change date" on the grid. `previous` is what the item had before, for CONFLICT checks and Undo. */
export type MoveInput = { start: string; end: string | null; allDay: boolean; previous: { start: string; end: string | null; allDay: boolean } };

/** A table source's state for the side panel and status line. */
export type SourceStatus = { sourceId: string; name: string | null; colour: string; state: "ok" | "broken" | "timeout" | "truncated"; reason?: string; withoutDate?: number };

/** What the empty-slot quick create and typed quick-add hand over. */
export type NewItemDraft = { kind: "event" | "meeting" | "task"; title: string; start: string; end: string; allDay: boolean };
