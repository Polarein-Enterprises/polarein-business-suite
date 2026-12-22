/*
 * 7.4 CA-4: guests search, busy markers, "Find a time", working hours and the person's event defaults (PBS-7.4.4).
 * Plain functions with injectable Google access; the actions in ../calendar-event-actions.ts validate and wrap them.
 * Free/busy shows busy blocks only, never titles (logic 9); a guest who shares nothing is "unknown" and never blocks anything.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { rankPeople } from "../../lib/people-search";
import { defaultWeek, findFreeSlots, type Busy, type WeekHours } from "../../lib/calendar/slots";
import { resolveTimezone } from "../../lib/calendar/tz";
import { db, schema } from "../db";
import { workspaceMeta } from "../meetings/core";
import type { CalendarUser } from "./action";
import { calendarFetch, INTERACTIVE_BACKOFF_MS } from "./google";
import { canSendMail, ctxOf, zoneOf, type EventDeps } from "./events";

const { users, calendarWorkingHours: wh, calendarPrefs: prefs, googleCalendars: gc } = schema;

/* Guests ------------------------------------------------------------------------------------------------------------- */

export type AttendeeHit = { email: string; name: string; outside: boolean };

/** Active Admins and Members matching name or email; clients never appear (logic 8). A full email typed in is offered as an outside guest. */
export async function searchAttendees(u: CalendarUser, query: string): Promise<AttendeeHit[]> {
  const q = query.trim().slice(0, 100);
  const rows = await db.select({ name: users.name, email: users.email }).from(users).where(and(eq(users.workspaceId, u.workspaceId), eq(users.active, true), isNull(users.removedAt), inArray(users.role, ["owner", "admin", "member"]))).orderBy(asc(users.name));
  const hits: AttendeeHit[] = rankPeople(rows, q, (r) => [r.name, r.email]).slice(0, q ? 8 : 200).map((r) => ({ email: r.email.toLowerCase(), name: r.name, outside: false }));
  if (z.string().email().safeParse(q).success && !hits.some((h) => h.email === q.toLowerCase())) hits.push({ email: q.toLowerCase(), name: q, outside: true });
  return hits;
}

/* Free and busy ------------------------------------------------------------------------------------------------------ */

export type Availability = { state: "free" | "busy" | "unknown"; busy: { start: string; end: string }[] };
const MAX_SPAN_MS = 8 * 86_400_000;

type Answer = { calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }> };
async function query(u: CalendarUser, emails: string[], from: number, to: number, deps: EventDeps): Promise<Record<string, Availability>> {
  if (!emails.length) return {};
  const r = await calendarFetch(ctxOf(u), "/freeBusy", { method: "POST", json: { timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), items: emails.map((id) => ({ id })) } }, { backoffMs: INTERACTIVE_BACKOFF_MS, ...deps.cf });
  const j = r.ok ? ((await r.json().catch(() => null)) as Answer | null) : null;
  return Object.fromEntries(
    emails.map((e) => {
      const c = j?.calendars?.[e];
      if (!c || c.errors?.length) return [e, { state: "unknown", busy: [] } as Availability];
      const busy = c.busy ?? [];
      return [e, { state: busy.length ? "busy" : "free", busy } as Availability];
    }),
  );
}

export const guestEmails = z.array(z.string().trim().toLowerCase().email()).max(100);

export async function getFreeBusy(u: CalendarUser, emails: string[], from: string, to: string, deps: EventDeps = {}): Promise<Record<string, Availability>> {
  const a = Date.parse(from);
  const b = Date.parse(to);
  if (!(b > a) || b - a > MAX_SPAN_MS) return {};
  return query(u, [...new Set([u.email.toLowerCase(), ...emails])], a, b, deps);
}

/* Find a time -------------------------------------------------------------------------------------------------------- */

const hhmm = (t: string) => t.slice(0, 5);
/** Saved hours for the people who are app users, in their own zone; everyone else gets 10:00–18:30 Monday to Friday in the organiser's zone (logic 10). */
export async function findSlots(u: CalendarUser, emails: string[], durationMin: number, fromIso: string, deps: EventDeps = {}) {
  const from = Date.parse(fromIso);
  const to = from + 7 * 86_400_000;
  const mine = u.email.toLowerCase();
  const all = [...new Set([mine, ...emails])];
  const [busy, accounts, ownZone] = await Promise.all([
    query(u, all, from, to, deps),
    db.select({ id: users.id, email: users.email, settings: users.settings }).from(users).where(and(eq(users.workspaceId, u.workspaceId), eq(users.active, true), isNull(users.removedAt))),
    zoneOf(u),
  ]);
  const wsZone = (await workspaceMeta(u.workspaceId)).timeZone;
  const byEmail = new Map(accounts.map((a) => [a.email.toLowerCase(), a]));
  const ids = all.flatMap((e) => (byEmail.get(e) ? [byEmail.get(e)!.id] : []));
  const rows = ids.length ? await db.select().from(wh).where(and(eq(wh.workspaceId, u.workspaceId), inArray(wh.userId, ids))) : [];
  const people = all.map((e) => {
    const acct = byEmail.get(e);
    if (!acct) return { busy: busy[e]?.state === "busy" ? busy[e].busy.map(span) : null, hours: defaultWeek(), timeZone: ownZone };
    const week = defaultWeek();
    for (const r of rows.filter((x) => x.userId === acct.id)) week[r.weekday] = { isWorking: r.isWorking, start: hhmm(r.startTime), end: hhmm(r.endTime) };
    return { busy: busy[e]?.state === "unknown" ? null : (busy[e]?.busy ?? []).map(span), hours: week, timeZone: resolveTimezone(acct.settings["general.timezone"], wsZone) };
  });
  return findFreeSlots({ from, durationMin, people }).map((s) => ({ start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString() }));
}
const span = (b: { start: string; end: string }): Busy => ({ start: Date.parse(b.start), end: Date.parse(b.end) });

/* Working hours ------------------------------------------------------------------------------------------------------ */

export const workingHoursSchema = z
  .array(z.object({ weekday: z.number().int().min(0).max(6), isWorking: z.boolean(), start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).refine((d) => d.end > d.start, { message: "Working hours must end after they start." }))
  .max(7);

export async function getWorkingHours(u: CalendarUser): Promise<WeekHours> {
  const week = defaultWeek();
  for (const r of await db.select().from(wh).where(eq(wh.userId, u.id))) week[r.weekday] = { isWorking: r.isWorking, start: hhmm(r.startTime), end: hhmm(r.endTime) };
  return week;
}

export async function setWorkingHours(u: CalendarUser, input: z.input<typeof workingHoursSchema>): Promise<WeekHours> {
  const days = workingHoursSchema.parse(input);
  for (const d of days) {
    await db
      .insert(wh)
      .values({ workspaceId: u.workspaceId, userId: u.id, weekday: d.weekday, isWorking: d.isWorking, startTime: d.start, endTime: d.end })
      .onConflictDoUpdate({ target: [wh.userId, wh.weekday], set: { isWorking: d.isWorking, startTime: d.start, endTime: d.end, updatedAt: new Date() } });
  }
  return getWorkingHours(u);
}

/* Defaults ----------------------------------------------------------------------------------------------------------- */

export const DURATIONS = [15, 30, 45, 60, 90, 120] as const;
export const defaultsSchema = z.object({ defaultAddMeet: z.boolean().optional(), defaultDurationMin: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60), z.literal(90), z.literal(120)]).optional(), defaultEventCalendarId: z.string().uuid().nullable().optional() });

export type EventDefaults = { addMeet: boolean; durationMin: number; calendarId: string | null; calendars: { id: string; name: string; isPrimary: boolean; colour: string }[]; canSendMail: boolean; timeZone: string };

/** Writable calendars of the person (never push calendars, never anyone else's), their defaults and whether Gmail sending is connected. */
export async function getDefaults(u: CalendarUser): Promise<EventDefaults> {
  const [cals, [p], mail, timeZone] = await Promise.all([
    db.select().from(gc).where(and(eq(gc.userId, u.id), eq(gc.workspaceId, u.workspaceId), isNull(gc.deletedAt), eq(gc.isPushCalendar, false), inArray(gc.accessRole, ["owner", "writer"]))).orderBy(asc(gc.name)),
    db.select().from(prefs).where(eq(prefs.userId, u.id)),
    canSendMail(u),
    zoneOf(u),
  ]);
  const chosen = cals.find((c) => c.id === p?.defaultEventCalendarId) ?? cals.find((c) => c.isPrimary) ?? cals[0];
  return { addMeet: p?.defaultAddMeet ?? true, durationMin: p?.defaultDurationMin ?? 30, calendarId: chosen?.id ?? null, calendars: cals.map((c) => ({ id: c.id, name: c.name, isPrimary: c.isPrimary, colour: c.colourOverride ?? c.googleColour })), canSendMail: mail, timeZone };
}

export async function setDefaults(u: CalendarUser, input: z.input<typeof defaultsSchema>): Promise<EventDefaults> {
  const d = defaultsSchema.parse(input);
  if (d.defaultEventCalendarId) {
    const [c] = await db.select({ id: gc.id }).from(gc).where(and(eq(gc.id, d.defaultEventCalendarId), eq(gc.userId, u.id), eq(gc.isPushCalendar, false), inArray(gc.accessRole, ["owner", "writer"]), isNull(gc.deletedAt)));
    if (!c) throw new (await import("../meetings/core")).MeetingError("FORBIDDEN", "Pick a calendar you can add events to.");
  }
  const set = Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined));
  await db.insert(prefs).values({ workspaceId: u.workspaceId, userId: u.id, ...set }).onConflictDoUpdate({ target: prefs.userId, set: { ...set, updatedAt: new Date() } });
  return getDefaults(u);
}
