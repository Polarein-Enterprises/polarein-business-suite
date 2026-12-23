/*
 * 7.4 CA-4: what a person may send when they create or change a Google event, and the Google request body built from it.
 * Pure (browser, server and tests). Times in the input are instants with an offset (timed) or "YYYY-MM-DD" (all-day, end
 * exclusive); Google gets the wall time in the person's zone plus the zone's NAME, so a repeating event keeps its clock time
 * across a daylight-saving change (logic 3).
 */
import { z } from "zod";
import { REPEATS, repeatRule, type Repeat } from "./repeat";

export const MAX_GUESTS = 100;
export const REQUEST_ID = /^[a-v0-9]{5,40}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const email = z.string().trim().toLowerCase().max(254).email("That email address isn't valid.");

/** A fresh client-made id: 26 characters from a to v and 0 to 9, used as the Google event id (logic 1). */
export function newRequestId(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return Array.from(random(26), (b) => "0123456789abcdefghijklmnopqrstuv"[b % 32]).join("");
}

const when = z.object({ allDay: z.boolean(), start: z.string().max(40), end: z.string().max(40) });
const checkWhen = (v: { allDay: boolean; start: string; end: string }, ctx: z.RefinementCtx) => {
  const ok = v.allDay ? DATE.test(v.start) && DATE.test(v.end) : !Number.isNaN(Date.parse(v.start)) && !Number.isNaN(Date.parse(v.end)) && /(Z|[+-]\d{2}:?\d{2})$/.test(v.start) && /(Z|[+-]\d{2}:?\d{2})$/.test(v.end);
  if (!ok) return ctx.addIssue({ code: "custom", message: v.allDay ? "Pick the dates of the event." : "Pick a start and an end time.", path: ["start"] });
  if (!(v.allDay ? v.end > v.start : Date.parse(v.end) > Date.parse(v.start))) ctx.addIssue({ code: "custom", message: "The event must end after it starts.", path: ["end"] });
};

const guests = z.array(email).max(MAX_GUESTS, "Add up to 100 guests").transform((g) => [...new Set(g)]);
const text = (n: number) => z.string().max(n);

export const createEventSchema = when
  .extend({
    requestId: z.string().regex(REQUEST_ID, "Reload the page and try again."),
    calendarId: z.string().uuid(),
    title: text(1024),
    description: text(8192).optional(),
    location: text(1024).optional(),
    guests: guests.default([]),
    addMeet: z.boolean().default(false),
    repeat: z.enum(REPEATS).default("none"),
  })
  .superRefine(checkWhen);
export type CreateEventInput = z.input<typeof createEventSchema>;

/** Changed fields only. Time is all or nothing: allDay, start and end travel together. */
export const patchEventSchema = z
  .object({
    title: text(1024).optional(),
    description: text(8192).nullable().optional(),
    location: text(1024).nullable().optional(),
    guests: guests.optional(),
    addMeet: z.literal(true).optional(),
    when: when.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.when) checkWhen(v.when, ctx);
  });
export type EventPatch = z.input<typeof patchEventSchema>;

export const scopeSchema = z.enum(["this", "all"]);
export type Scope = z.infer<typeof scopeSchema>;

/* Google shapes ---------------------------------------------------------------------------------------------------- */

export type GTime = { date?: string; dateTime?: string; timeZone?: string };
export type GAttendee = { email: string; displayName?: string; responseStatus?: string; optional?: boolean; organizer?: boolean; self?: boolean; resource?: boolean };
export type GEvent = {
  id: string;
  etag?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: GTime;
  end?: GTime;
  attendees?: GAttendee[];
  organizer?: { email?: string; self?: boolean };
  creator?: { email?: string; self?: boolean };
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: GTime;
  iCalUID?: string;
  htmlLink?: string;
  hangoutLink?: string;
  conferenceData?: { createRequest?: { status?: { statusCode?: string } }; entryPoints?: { entryPointType?: string; uri?: string }[] };
  guestsCanModify?: boolean;
  visibility?: string;
  colorId?: string;
  updated?: string;
  sequence?: number;
};

/* Time -------------------------------------------------------------------------------------------------------------- */

/** "2026-12-21T10:00:00" : the wall clock of an instant in `timeZone`. */
export function wallTime(instant: string | number | Date, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

const gTime = (allDay: boolean, v: string, timeZone: string): GTime => (allDay ? { date: v } : { dateTime: wallTime(v, timeZone), timeZone });

/* Bodies ------------------------------------------------------------------------------------------------------------ */

/** The `events.insert` body (logic 4). No `sendUpdates=all`: invitations leave from the organiser's Gmail (decision Q2). */
export function createBody(i: z.output<typeof createEventSchema>, timeZone: string): Record<string, unknown> {
  const startDay = i.allDay ? i.start : wallTime(i.start, timeZone).slice(0, 10);
  const recurrence = repeatRule(i.repeat as Repeat, startDay);
  return {
    id: i.requestId,
    summary: i.title,
    ...(i.description ? { description: i.description } : {}),
    ...(i.location ? { location: i.location } : {}),
    start: gTime(i.allDay, i.start, timeZone),
    end: gTime(i.allDay, i.end, timeZone),
    ...(i.guests.length ? { attendees: i.guests.map((e) => ({ email: e })) } : {}),
    ...(recurrence ? { recurrence } : {}),
    ...(i.addMeet ? { conferenceData: { createRequest: { requestId: i.requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
  };
}

/** The `events.patch` body: only what differs from `current` (logic 12). Empty object when nothing changed. */
export function patchBody(p: z.output<typeof patchEventSchema>, current: { title: string; description: string | null; location: string | null; guests: string[]; allDay: boolean; start: string; end: string }, timeZone: string, requestId: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (p.title !== undefined && p.title !== current.title) out.summary = p.title;
  if (p.description !== undefined && (p.description ?? "") !== (current.description ?? "")) out.description = p.description ?? "";
  if (p.location !== undefined && (p.location ?? "") !== (current.location ?? "")) out.location = p.location ?? "";
  if (p.guests) {
    const same = p.guests.length === current.guests.length && p.guests.every((g) => current.guests.includes(g));
    if (!same) out.attendees = p.guests.map((e) => ({ email: e }));
  }
  if (p.when) {
    const w = p.when;
    const same = w.allDay === current.allDay && (w.allDay ? w.start === current.start && w.end === current.end : Date.parse(w.start) === Date.parse(current.start) && Date.parse(w.end) === Date.parse(current.end));
    if (!same) {
      out.start = gTime(w.allDay, w.start, timeZone);
      out.end = gTime(w.allDay, w.end, timeZone);
    }
  }
  if (p.addMeet) out.conferenceData = { createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } };
  return out;
}

/** The join link of a Google event, if it has one. */
export function meetUrl(e: Pick<GEvent, "hangoutLink" | "conferenceData">): string | null {
  return e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ?? null;
}

/** Meet is still being made (logic 5). */
export const meetPending = (e: Pick<GEvent, "conferenceData">) => e.conferenceData?.createRequest?.status?.statusCode === "pending";
