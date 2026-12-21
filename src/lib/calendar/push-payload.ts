/*
 * 7.4 Calendar, outbound (PBS-7.4.5, 7.4.6): the Google event body for one table row. Pure: no database, no network.
 * Rules: PRD "Pushing table dates", logic 6 and 12. NEVER guests (no "attendees" key) and NEVER reminders (only useDefault:false).
 */
import { createHash } from "node:crypto";
import { parseDate } from "../props/registry";

export type PushTitleMode = "row_title" | "table_and_row" | "busy_only";
export type PushColour = "gray" | "blue" | "pink" | "olive" | "teal" | "green" | "amber" | "red" | "purple" | "orange";

/** Google's 11 event colours (colorId → hex, from the Colors API). */
export const GOOGLE_EVENT_COLOURS: Record<string, string> = {
  "1": "#a4bdfc", "2": "#7ae7bf", "3": "#dbadff", "4": "#ff887c", "5": "#fbd75b", "6": "#ffb878",
  "7": "#46d6db", "8": "#e1e1e1", "9": "#5484ed", "10": "#51b749", "11": "#dc2127",
};
/** The tag palette's vivid colours as sRGB, close enough to pick the nearest Google colour. */
const UI_HEX: Record<PushColour, string> = {
  gray: "#8e8e93", blue: "#3b82f6", pink: "#ec6fa3", olive: "#9aa23a", teal: "#14b8a6",
  green: "#34a853", amber: "#f5b301", red: "#e5484d", purple: "#8b5cf6", orange: "#f08a24",
};
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** colorId of the Google colour nearest to the source colour. */
export function nearestGoogleColour(colour: PushColour): string {
  const c = rgb(UI_HEX[colour] ?? UI_HEX.blue);
  let best = "9";
  let bestD = Infinity;
  for (const [id, hex] of Object.entries(GOOGLE_EVENT_COLOURS)) {
    const d = rgb(hex).reduce((s, v, i) => s + (v - c[i]) ** 2, 0);
    if (d < bestD) [best, bestD] = [id, d];
  }
  return best;
}

/** Same id for the same source and row, so a retry after a timeout cannot double-insert. Google ids allow a-v and 0-9; hex fits. */
export const pushEventId = (sourceId: string, rowId: string) => createHash("sha256").update(`${sourceId}:${rowId}`).digest("hex");

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const addMinutes = (wall: string, n: number) => new Date(Date.parse(`${wall}:00Z`) + n * 60_000).toISOString().slice(0, 16);

export type EventTime = { date: string } | { dateTime: string; timeZone: string };

/**
 * The row's date cell (and optional end cell) as Google start/end. Date-only → all-day with end = last day + 1 (Google's rule).
 * A time with no end → 60 minutes. A range runs start to end. Times are wall times in `tz`. Null when there is no usable date.
 */
export function eventTimes(value: unknown, endValue: unknown, tz: string): { start: EventTime; end: EventTime } | null {
  const raw = value && typeof value === "object" && "start" in value ? joinObj(value as { start?: unknown; end?: unknown }) : value;
  const p = parseDate(raw);
  if (!p) return null;
  let end = p.end;
  if (!end && endValue !== undefined && endValue !== null && endValue !== "") {
    const e = parseDate(endValue)?.start ?? null;
    if (e && e.slice(0, 10) >= p.start.slice(0, 10)) end = p.time ? (e.length > 10 ? e : `${e}T${p.start.slice(11)}`) : e.slice(0, 10);
    if (end && p.time && end < p.start) end = null;
  }
  if (!p.time) return { start: { date: p.start }, end: { date: addDays(end ?? p.start, 1) } };
  const stop = end && end > p.start ? end : addMinutes(p.start, 60);
  return { start: { dateTime: `${p.start}:00`, timeZone: tz }, end: { dateTime: `${stop}:00`, timeZone: tz } };
}
const joinObj = (o: { start?: unknown; end?: unknown }) => (typeof o.start === "string" ? (typeof o.end === "string" && o.end ? `${o.start}/${o.end}` : o.start) : null);

export type PayloadInput = {
  sourceId: string;
  rowId: string;
  rowTitle: string | null | undefined;
  tableName: string;
  mode: PushTitleMode;
  colour: PushColour;
  value: unknown;
  endValue?: unknown;
  /** The push calendar's time zone, for timed values. */
  timeZone: string;
  /** App origin (no trailing slash) for the row link; null leaves the link out. */
  origin: string | null;
};

export const EDIT_NOTE = "Edit this date in the table. Changes made here are replaced.";

export type CalendarEventBody = {
  summary: string;
  description?: string;
  start: EventTime;
  end: EventTime;
  colorId: string;
  guestsCanModify: false;
  reminders: { useDefault: false };
  extendedProperties: { private: { polareinSourceId: string; polareinRowId: string } };
};

/** The title as it will look in Google. */
export function pushTitle(mode: PushTitleMode, tableName: string, rowTitle: string | null | undefined): string {
  if (mode === "busy_only") return "Busy";
  const t = (rowTitle ?? "").trim() || "Untitled";
  return mode === "table_and_row" ? `${tableName}: ${t}` : t;
}

/** Body plus its sha256, or null when the row has no usable date. Key order is fixed so the hash is stable. */
export function buildCalendarEventPayload(i: PayloadInput): { body: CalendarEventBody; hash: string } | null {
  const times = eventTimes(i.value, i.endValue, i.timeZone);
  if (!times) return null;
  const body: CalendarEventBody = {
    summary: pushTitle(i.mode, i.tableName, i.rowTitle),
    ...(i.mode === "busy_only" ? {} : { description: [i.tableName, ...(i.origin ? [`${i.origin}/p/${i.rowId}`] : []), EDIT_NOTE].join("\n") }),
    start: times.start,
    end: times.end,
    colorId: nearestGoogleColour(i.colour),
    guestsCanModify: false,
    reminders: { useDefault: false },
    extendedProperties: { private: { polareinSourceId: i.sourceId, polareinRowId: i.rowId } },
  };
  return { body, hash: createHash("sha256").update(JSON.stringify(body)).digest("hex") };
}

type GoogleTime = { date?: string; dateTime?: string };
const sameTime = (g: GoogleTime | undefined, w: EventTime, zonedToUtc: (wall: string, tz: string) => Date | null) => {
  if (!g) return false;
  if ("date" in w) return g.date === w.date;
  const at = zonedToUtc(w.dateTime.slice(0, 16), w.timeZone);
  return !!g.dateTime && !!at && Date.parse(g.dateTime) === at.getTime();
};

/** Does the event Google holds still match what we would send? (nightly check: anything else is patched back.) */
export function eventMatches(g: Record<string, unknown>, body: CalendarEventBody, zonedToUtc: (wall: string, tz: string) => Date | null): boolean {
  const rem = g.reminders as { useDefault?: boolean; overrides?: unknown[] } | undefined;
  return (
    g.status !== "cancelled" &&
    g.summary === body.summary &&
    (g.description ?? undefined) === body.description &&
    (g.colorId ?? undefined) === body.colorId &&
    !(Array.isArray(g.attendees) && g.attendees.length) &&
    !rem?.overrides?.length &&
    sameTime(g.start as GoogleTime, body.start, zonedToUtc) &&
    sameTime(g.end as GoogleTime, body.end, zonedToUtc)
  );
}
