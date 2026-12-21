/*
 * 7.4 Calendar: one Google event (events.list item) into the shape of a calendar_events row (build plan CA-1 logic 5).
 * Pure: no database, no network, so it is tested with plain objects. Google content is untrusted text; it is only length-capped here.
 */
import type { CalendarAttendee } from "../../server/db/schema";

export type GoogleEvent = {
  id?: string;
  status?: string;
  etag?: string;
  htmlLink?: string;
  iCalUID?: string;
  recurringEventId?: string;
  summary?: string;
  description?: string;
  location?: string;
  visibility?: string;
  colorId?: string;
  updated?: string;
  eventType?: string;
  locked?: boolean;
  guestsCanModify?: boolean;
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
  organizer?: { email?: string; self?: boolean };
  creator?: { email?: string; self?: boolean };
  attendees?: { email?: string; displayName?: string; responseStatus?: string; optional?: boolean; organizer?: boolean; self?: boolean; resource?: boolean }[];
};

/** What the mapper needs to know about the calendar the event came from. */
export type MapContext = { calendarGoogleId: string; calendarTimeZone: string; accessRole: "owner" | "writer" | "reader" | "free_busy_reader"; selfEmail?: string | null };

export type MyResponse = "none" | "needs_action" | "accepted" | "declined" | "tentative";
/** The columns Google decides. created_in_app, ids and timestamps of our own are not here: the sync never overwrites them. */
export type EventRow = {
  googleEventId: string;
  icalUid: string | null;
  recurringEventId: string | null;
  title: string;
  description: string | null;
  location: string | null;
  isAllDay: boolean;
  startsAt: Date;
  endsAt: Date;
  startDate: string | null;
  endDate: string | null;
  timeZone: string;
  status: "confirmed" | "tentative";
  myResponse: MyResponse;
  attendees: CalendarAttendee[];
  organizerEmail: string | null;
  creatorEmail: string | null;
  conferenceUrl: string | null;
  htmlLink: string;
  visibility: string;
  colorId: string | null;
  canEdit: boolean;
  etag: string;
  googleUpdatedAt: Date;
};
export type Mapped = { kind: "deleted"; googleEventId: string } | { kind: "event"; row: EventRow } | { kind: "skip" };

const MAX_ATTENDEES = 200; // calendar_events_attendees check
const cap = (s: string | undefined, n: number) => (s ? s.slice(0, n) : null);
const DAY = 86_400_000;

/** Offset (ms, east positive) of `zone` at the instant `t`. */
function zoneOffset(t: number, zone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
}

/** The instant at which the wall clock in `zone` reads `y-m-d h:mi` (DST safe: the offset is looked up twice). */
export function zonedToInstant(ymd: string, hms: string, zone: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const [h, mi, s] = hms.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, h || 0, mi || 0, s || 0);
  const first = wall - zoneOffset(wall, zone);
  return new Date(wall - zoneOffset(first, zone));
}

const validZone = (z: string | undefined): z is string => {
  if (!z) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

const RESPONSE: Record<string, MyResponse> = { accepted: "accepted", declined: "declined", tentative: "tentative", needsAction: "needs_action" };

/** `dateTime` with an offset is an instant; one without is wall time in the event's zone. */
function instant(dt: string, zone: string): Date | null {
  if (/(Z|[+-]\d\d:?\d\d)$/i.test(dt)) {
    const d = new Date(dt);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d(?::\d\d)?)/.exec(dt);
  return m ? zonedToInstant(m[1], m[2].length === 5 ? `${m[2]}:00` : m[2], zone) : null;
}

const isDate = (s: string | undefined): s is string => !!s && /^\d{4}-\d\d-\d\d$/.test(s);

export function mapGoogleEvent(g: GoogleEvent, ctx: MapContext): Mapped {
  if (!g.id) return { kind: "skip" };
  // A cancelled event in an incremental sync may carry nothing but its id.
  if (g.status === "cancelled") return { kind: "deleted", googleEventId: g.id };

  const calZone = validZone(ctx.calendarTimeZone) ? ctx.calendarTimeZone : "UTC";
  let startsAt: Date | null;
  let endsAt: Date | null;
  let startDate: string | null = null;
  let endDate: string | null = null;
  let timeZone = calZone;
  const allDay = isDate(g.start?.date);
  if (allDay) {
    startDate = g.start!.date!;
    // Google's end date is exclusive; a missing or broken one means a single day.
    endDate = isDate(g.end?.date) && g.end!.date! > startDate ? g.end!.date! : new Date(Date.parse(`${startDate}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
    startsAt = zonedToInstant(startDate, "00:00:00", calZone);
    endsAt = zonedToInstant(endDate, "00:00:00", calZone);
  } else {
    if (!g.start?.dateTime) return { kind: "skip" };
    timeZone = validZone(g.start.timeZone) ? g.start.timeZone : calZone;
    startsAt = instant(g.start.dateTime, timeZone);
    endsAt = g.end?.dateTime ? instant(g.end.dateTime, validZone(g.end.timeZone) ? g.end.timeZone : timeZone) : startsAt;
    if (!startsAt) return { kind: "skip" };
    if (!endsAt || endsAt < startsAt) endsAt = startsAt; // calendar_events_range: ends_at >= starts_at
  }

  const guests = g.attendees ?? [];
  const self = guests.find((a) => a.self);
  const org = g.organizer?.email?.toLowerCase();
  const ownedHere = !g.organizer || g.organizer.self === true || org === ctx.calendarGoogleId.toLowerCase() || (!!ctx.selfEmail && org === ctx.selfEmail.toLowerCase());
  const writable = ctx.accessRole === "owner" || ctx.accessRole === "writer";
  const readOnlyType = g.eventType === "birthday" || g.eventType === "fromGmail";
  const canEdit = writable && !g.locked && !readOnlyType && (ownedHere || g.guestsCanModify === true);

  const video = g.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;
  const attendees: CalendarAttendee[] = guests
    .filter((a) => a.email)
    .slice(0, MAX_ATTENDEES)
    .map((a) => ({ email: a.email!, ...(a.displayName ? { name: a.displayName } : {}), ...(a.responseStatus ? { response: a.responseStatus } : {}), ...(a.optional ? { optional: true } : {}), ...(a.organizer ? { organizer: true } : {}), ...(a.self ? { self: true } : {}), ...(a.resource ? { resource: true } : {}) }));
  const updated = g.updated ? new Date(g.updated) : null;

  return {
    kind: "event",
    row: {
      googleEventId: g.id,
      icalUid: g.iCalUID ?? null,
      recurringEventId: g.recurringEventId ?? null,
      title: (g.summary ?? "").slice(0, 1024),
      description: cap(g.description, 20_000),
      location: cap(g.location, 1024),
      isAllDay: allDay,
      startsAt,
      endsAt,
      startDate,
      endDate,
      timeZone,
      status: g.status === "tentative" ? "tentative" : "confirmed",
      myResponse: self?.responseStatus ? (RESPONSE[self.responseStatus] ?? "none") : "none",
      attendees,
      organizerEmail: g.organizer?.email ?? null,
      creatorEmail: g.creator?.email ?? null,
      conferenceUrl: g.hangoutLink ?? video ?? null,
      htmlLink: g.htmlLink ?? "",
      visibility: g.visibility ?? "default",
      colorId: g.colorId ?? null,
      canEdit,
      etag: g.etag ?? "",
      googleUpdatedAt: updated && !Number.isNaN(updated.getTime()) ? updated : new Date(0),
    },
  };
}
