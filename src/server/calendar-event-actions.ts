"use server";
/*
 * 7.4 CA-4 server actions: Google events (create, read, change, move, delete), guests, free/busy, working hours, defaults.
 * Each wraps its body in calendarAction() and validates with zod; the logic is in ./calendar/events.ts and ./calendar/freebusy.ts.
 */
import { z } from "zod";
import { type MoveInput, type NewItemDraft } from "@/lib/calendar/contracts";
import { createEventSchema, newRequestId, patchEventSchema, scopeSchema } from "@/lib/calendar/event-body";
import { calendarAction } from "./calendar/action";
import { createEvent, defaultCalendar, deleteEvent, getEvent, moveEvent, updateEvent } from "./calendar/events";
import { defaultsSchema, findSlots, getDefaults, getFreeBusy, getWorkingHours, guestEmails, searchAttendees, setDefaults, setWorkingHours, workingHoursSchema } from "./calendar/freebusy";
import { MeetingError } from "./meetings/core";

const ref = z.object({ calendarId: z.string().uuid(), eventId: z.string().uuid() });
const iso = z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), "Pick a valid time.");
const moveSchema = z.object({
  start: z.string().max(40),
  end: z.string().max(40).nullable(),
  allDay: z.boolean(),
  previous: z.object({ start: z.string().max(40), end: z.string().max(40).nullable(), allDay: z.boolean() }),
});

export async function createCalendarEvent(input: unknown) {
  return calendarAction((u) => createEvent(u, createEventSchema.parse(input) as never));
}
export async function getCalendarEvent(r: unknown) {
  return calendarAction((u) => getEvent(u, ref.parse(r)));
}
/** `etag` is the version the dialog opened with; Google answers 412 if the event moved on. */
export async function updateCalendarEvent(r: unknown, patch: unknown, scope: unknown, etag?: unknown) {
  return calendarAction((u) => updateEvent(u, ref.parse(r), patchEventSchema.parse(patch), scopeSchema.parse(scope), z.string().max(200).optional().parse(etag)));
}
export async function deleteCalendarEvent(r: unknown, scope: unknown, sendCancellation: unknown) {
  return calendarAction((u) => deleteEvent(u, ref.parse(r), scopeSchema.parse(scope), z.boolean().parse(sendCancellation)));
}

/** Drag or resize of a Google event; "this" or "all" for a repeating one (decision Q4). */
export async function moveCalendarEvent(r: { calendarId: string; eventId: string }, move: MoveInput, scope: "this" | "all") {
  return calendarAction((u) => moveEvent(u, ref.parse(r), moveSchema.parse(move), scopeSchema.parse(scope)));
}

/** Quick create and typed quick-add (decision 3): a plain event on the default calendar with the person's defaults. */
export async function createQuickEvent(draft: NewItemDraft) {
  return calendarAction(async (u) => {
    const d = z.object({ kind: z.literal("event"), title: z.string().max(1024), start: z.string().max(40), end: z.string().max(40), allDay: z.boolean() }).parse(draft);
    const cal = await defaultCalendar(u);
    if (!cal) throw new MeetingError("VALIDATION", "Connect Google and pick a calendar you can add events to.");
    const p = await getDefaults(u);
    return createEvent(u, createEventSchema.parse({ requestId: newRequestId(), calendarId: cal.id, title: d.title, start: d.start, end: d.end, allDay: d.allDay, addMeet: p.addMeet && !d.allDay }) as never);
  });
}

export async function searchAttendeesAction(query: unknown) {
  return calendarAction((u) => searchAttendees(u, z.string().max(100).parse(query)));
}
export async function getCalendarFreeBusy(emails: unknown, from: unknown, to: unknown) {
  return calendarAction((u) => getFreeBusy(u, guestEmails.parse(emails), iso.parse(from), iso.parse(to)));
}
export async function findCalendarFreeSlots(emails: unknown, durationMin: unknown, from: unknown) {
  return calendarAction((u) => findSlots(u, guestEmails.parse(emails), z.number().int().min(15).max(480).parse(durationMin), iso.parse(from)));
}
export async function getCalendarEventDefaults() {
  return calendarAction((u) => getDefaults(u));
}
export async function setCalendarEventDefaults(input: unknown) {
  return calendarAction((u) => setDefaults(u, defaultsSchema.parse(input)));
}
export async function getCalendarWorkingHours() {
  return calendarAction((u) => getWorkingHours(u));
}
export async function setCalendarWorkingHours(input: unknown) {
  return calendarAction((u) => setWorkingHours(u, workingHoursSchema.parse(input)));
}
