/*
 * 7.4 CA-4: create, read, change, move and delete Google events as the signed-in person (PBS-7.4.4). Plain functions with
 * injectable Google access (`deps`), so tests run against a fake and no mail leaves. The server actions in
 * ../calendar-event-actions.ts wrap these in calendarAction() and zod.
 *
 * Rules kept here:
 * - Only calendars the CALLER owns (google_calendars.user_id) are touched, checked on every call; writing needs access_role
 *   owner or writer and never a push calendar. Another person's rows are never read.
 * - Google is always called with sendUpdates=none. Invitations, updates and cancellations leave from the organiser's own
 *   Gmail (decision Q2), through src/server/meetings/invite.ts. A mail failure is a warning; it never undoes the event.
 * - Times go to Google as wall time plus the zone's name (src/lib/calendar/event-body.ts).
 */
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { zonedToUtc } from "../../lib/reminders";
import { mapGoogleEvent } from "../../lib/calendar/map-event";
import { createBody, createEventSchema, meetPending, meetUrl, patchBody, patchEventSchema, wallTime, type EventPatch, type CreateEventInput, type GEvent, type Scope } from "../../lib/calendar/event-body";
import { exLine, exValue, moveSeries } from "../../lib/calendar/series";
import { resolveTimezone } from "../../lib/calendar/tz";
import type { MoveInput } from "../../lib/calendar/contracts";
import { db, schema } from "../db";
import { MeetingError, workspaceMeta } from "../meetings/core";
import { buildInviteRaw, type Invite } from "../meetings/invite";
import { GMAIL_SEND_SCOPE, type PlatformCtx } from "../meetings/platforms";
import type { CalendarUser } from "./action";
import { calendarFetch, GoogleUnavailable, INTERACTIVE_BACKOFF_MS, type CalendarFetchDeps } from "./google";
import { queueCalendarSync } from "./sync";
import { translator } from "../../i18n/translator";
import { workspaceLanguage } from "../recipient-words";

const { googleCalendars: gc, calendarEvents: ce, userConnections: uc } = schema;
type CalRow = typeof gc.$inferSelect;
type EvRow = typeof ce.$inferSelect;

export type EventDeps = {
  /** Fake fetch, sleep and token for calendarFetch. */
  cf?: CalendarFetchDeps;
  sleep?: (ms: number) => Promise<void>;
  /** Sends one invitation mail from the organiser's Gmail; returns a warning text on failure. Default: Gmail through calendarFetch. */
  sendMail?: (ctx: PlatformCtx, raw: string) => Promise<string | null>;
};

export type EventView = {
  id: string;
  calendarId: string;
  calendarName: string;
  googleEventId: string;
  recurring: boolean;
  title: string;
  description: string | null;
  location: string | null;
  allDay: boolean;
  /** An instant (ISO, UTC) for timed events, a date for all-day (end exclusive). */
  start: string;
  end: string;
  timeZone: string;
  guests: { email: string; name?: string; response?: string; organizer?: boolean; resource?: boolean }[];
  organizerEmail: string | null;
  isOrganizer: boolean;
  conferenceUrl: string | null;
  htmlLink: string;
  canEdit: boolean;
  /** The calendar is writable, so Delete works (on someone else's event it removes only the person's own copy). */
  canDelete: boolean;
  readOnlyReason: string | null;
  etag: string;
  myResponse: EvRow["myResponse"];
  createdInApp: boolean;
};
export type EventResult = { event: EventView; warning?: string; meetPending?: boolean };

export const ctxOf = (u: CalendarUser): PlatformCtx => ({ workspaceId: u.workspaceId, userId: u.id, email: u.email });
export async function zoneOf(u: CalendarUser) {
  return resolveTimezone(u.settings["general.timezone"], (await workspaceMeta(u.workspaceId)).timeZone);
}

const GONE = "This event doesn't exist or you can't open it.";
const eid = encodeURIComponent;

/* Ownership ---------------------------------------------------------------------------------------------------------- */

/** The caller's own calendar. `write` also needs owner/writer and a non-push calendar. */
export async function ownCalendar(u: CalendarUser, calendarId: string, write: boolean): Promise<CalRow> {
  const [cal] = await db.select().from(gc).where(and(eq(gc.id, calendarId), eq(gc.userId, u.id), eq(gc.workspaceId, u.workspaceId), isNull(gc.deletedAt)));
  if (!cal) throw new MeetingError("NOT_FOUND", GONE);
  if (write && (cal.isPushCalendar || (cal.accessRole !== "owner" && cal.accessRole !== "writer"))) throw new MeetingError("FORBIDDEN", "You can't add or change events on this calendar.");
  return cal;
}

async function ownEvent(u: CalendarUser, ref: { calendarId: string; eventId: string }, write: boolean) {
  const cal = await ownCalendar(u, ref.calendarId, write);
  const [ev] = await db.select().from(ce).where(and(eq(ce.id, ref.eventId), eq(ce.calendarId, cal.id), isNull(ce.deletedAt)));
  if (!ev) throw new MeetingError("NOT_FOUND", GONE);
  return { cal, ev };
}

/* Google rows ------------------------------------------------------------------------------------------------------- */

async function upsert(u: CalendarUser, cal: CalRow, e: GEvent, createdInApp = false): Promise<EvRow> {
  // The one Google→row mapper (the same the sync uses), so a saved event and a synced one are the same row.
  const m = mapGoogleEvent(e, { calendarGoogleId: cal.googleId, calendarTimeZone: cal.timeZone, accessRole: cal.accessRole, selfEmail: (await ownConnection(u))?.accountEmail ?? u.email });
  if (m.kind !== "event") throw new GoogleUnavailable();
  const v = { ...m.row, workspaceId: u.workspaceId, calendarId: cal.id, createdInApp, deletedAt: null };
  const { createdInApp: _keep, calendarId: _c, googleEventId: _g, workspaceId: _w, ...update } = v;
  const [row] = await db
    .insert(ce)
    .values(v)
    .onConflictDoUpdate({ target: [ce.calendarId, ce.googleEventId], set: { ...update, ...(createdInApp ? { createdInApp } : {}), updatedAt: new Date() } })
    .returning();
  return row;
}

/** The caller organised it: Google lists them as organiser, or the organiser is the calendar itself, or nobody was invited. */
const isOrganizer = (cal: Pick<CalRow, "googleId">, r: EvRow) => r.attendees.some((a) => a.organizer && a.self) || r.organizerEmail?.toLowerCase() === cal.googleId.toLowerCase() || !r.attendees.length;

export function viewOf(cal: Pick<CalRow, "id" | "name" | "googleId" | "accessRole" | "isPushCalendar">, r: EvRow): EventView {
  const organizer = r.attendees.find((a) => a.organizer);
  const who = organizer?.name ?? r.organizerEmail;
  return {
    id: r.id,
    calendarId: cal.id,
    calendarName: cal.name,
    googleEventId: r.googleEventId,
    recurring: Boolean(r.recurringEventId),
    title: r.title,
    description: r.description,
    location: r.location,
    allDay: r.isAllDay,
    start: r.isAllDay ? r.startDate! : r.startsAt.toISOString(),
    end: r.isAllDay ? r.endDate! : r.endsAt.toISOString(),
    timeZone: r.timeZone,
    guests: r.attendees.filter((a) => !a.self || r.attendees.length > 1).map((a) => ({ email: a.email, name: a.name, response: a.response, organizer: a.organizer, resource: a.resource })),
    organizerEmail: r.organizerEmail,
    isOrganizer: isOrganizer(cal, r),
    conferenceUrl: r.conferenceUrl,
    htmlLink: r.htmlLink,
    canEdit: r.canEdit,
    canDelete: (cal.accessRole === "owner" || cal.accessRole === "writer") && !cal.isPushCalendar,
    readOnlyReason: r.canEdit ? null : cal.accessRole === "reader" || cal.accessRole === "free_busy_reader" || cal.isPushCalendar ? "This calendar is read-only." : who ? `Only ${who}, who organised this, can change it.` : "Only the organiser can change this event.",
    etag: r.etag,
    myResponse: r.myResponse,
    createdInApp: r.createdInApp,
  };
}

/* Google calls ------------------------------------------------------------------------------------------------------ */

const calPath = (cal: CalRow) => `/calendars/${eid(cal.googleId)}/events`;

async function readJson<T>(res: Response): Promise<T | null> {
  return (await res.json().catch(() => null)) as T | null;
}

/** A failed answer from Google, in plain words (logic 7); nothing is written. */
function refused(res: Response): MeetingError {
  if (res.status === 403) return new MeetingError("FORBIDDEN", "Google doesn't let you change this event.");
  if (res.status === 404 || res.status === 410) return new MeetingError("NOT_FOUND", GONE);
  if (res.status === 400) return new MeetingError("VALIDATION", "Google didn't accept the event. Check a guest's email address and the times.");
  return new MeetingError("VALIDATION", "Google Calendar did not answer. Your event was not saved. Try again.");
}

/** A person is waiting: fail soon rather than back off for minutes. */
const gfetch = (ctx: PlatformCtx, path: string, init: Parameters<typeof calendarFetch>[2], deps: CalendarFetchDeps | undefined) => calendarFetch(ctx, path, init, { backoffMs: INTERACTIVE_BACKOFF_MS, ...deps });

async function getGoogle(ctx: PlatformCtx, cal: CalRow, id: string, deps: EventDeps): Promise<GEvent | null> {
  const r = await gfetch(ctx, `${calPath(cal)}/${eid(id)}`, {}, deps.cf);
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) throw refused(r);
  return readJson<GEvent>(r);
}

/* Mail from the organiser's Gmail ------------------------------------------------------------------------------------ */

async function ownConnection(u: CalendarUser) {
  const [c] = await db.select().from(uc).where(and(eq(uc.userId, u.id), eq(uc.workspaceId, u.workspaceId), eq(uc.provider, "google")));
  return c ?? null;
}
export const canSendMail = async (u: CalendarUser) => Boolean((await ownConnection(u))?.scopes.includes(GMAIL_SEND_SCOPE));

const defaultSend = (deps: EventDeps) => async (ctx: PlatformCtx, raw: string): Promise<string | null> => {
  const r = await gfetch(ctx, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", json: { raw } }, { ...deps.cf, backoffMs: [] });
  return r.ok ? null : "Gmail couldn't send the invitations.";
};

/** One REQUEST (new or updated) or CANCEL mail to the guests, from the organiser's own Gmail. Returns a warning, never throws. */
async function mailGuests(u: CalendarUser, e: GEvent, method: Invite["method"], timeZone: string, deps: EventDeps, to_?: string[], asked?: boolean): Promise<string | undefined> {
  const to = [...new Set((to_ ?? (e.attendees ?? []).filter((a) => !a.self && !a.organizer && !a.resource).map((a) => a.email)).map((a) => a.toLowerCase()))];
  if (!to.length || !e.start || !e.end) return undefined;
  // A choice made in the dialog just now (`asked`) wins. Without one, the event of a PBS meeting follows that meeting's "Email invitations" choice.
  const ids = [e.id, e.recurringEventId].filter((x): x is string => Boolean(x));
  const own = await db.select({ options: schema.meetings.options }).from(schema.meetings).where(and(eq(schema.meetings.workspaceId, u.workspaceId), inArray(schema.meetings.externalEventId, ids)));
  if (!asked && own.length && !own.some((m) => m.options.emailInvites === true)) return undefined;
  const conn = await ownConnection(u);
  if (!conn?.scopes.includes(GMAIL_SEND_SCOPE)) return "Guests weren't emailed. Reconnect Google to send invitations from your email.";
  const at = (t: NonNullable<GEvent["start"]>) => (t.dateTime ? new Date(t.dateTime) : new Date(`${t.date}T00:00:00Z`));
  try {
    // One occurrence of a series is named by when it was first meant to start, so a guest's calendar touches only that one.
    const recurrenceId = e.recurringEventId ? (e.originalStartTime?.dateTime ?? e.originalStartTime?.date ?? originalStart(e.id) ?? e.start.dateTime ?? e.start.date) : undefined;
    const recurrence = e.recurringEventId ? undefined : e.recurrence;
    // A series is written in its own zone, or its weekday and its hour after a clock change come out wrong.
    const zone = (recurrence?.length && e.start.timeZone) || timeZone;
    // A cancellation outranks what guests hold. For removed guests (`to_`) the guest change already raised the number.
    const sequence = (e.sequence ?? 0) + (method === "CANCEL" && !to_ ? 1 : 0);
    const raw = buildInviteRaw({ method, allDay: Boolean(e.start.date), recurrence, recurrenceId, uid: e.iCalUID ?? e.id, sequence, from: conn.accountEmail ?? u.email, to, title: e.summary || "(No title)", startsAt: at(e.start), endsAt: at(e.end), timeZone: zone, meetUrl: meetUrl(e), agenda: e.description ?? null }, undefined, translator(await workspaceLanguage(db, u.workspaceId), "mail.invite"));
    const warn = await (deps.sendMail ?? defaultSend(deps))(ctxOf(u), raw);
    return warn ?? undefined;
  } catch {
    return "Guests weren't emailed. Gmail couldn't be reached.";
  }
}

/** Occurrences deleted one at a time are only cancelled instances in Google: a series mail must leave them out (EXDATE). */
async function withSkipped(ctx: PlatformCtx, cal: CalRow, e: GEvent, deps: EventDeps): Promise<GEvent> {
  if (!e.recurrence?.length || !e.start) return e;
  const res = await gfetch(ctx, `${calPath(cal)}/${eid(e.id)}/instances?showDeleted=true&maxResults=2500`, {}, deps.cf).catch(() => null);
  const items = res?.ok ? ((await readJson<{ items?: GEvent[] }>(res))?.items ?? []) : [];
  const zone = e.start.timeZone ?? cal.timeZone;
  const gone = items.filter((i) => i.status === "cancelled").flatMap((i) => i.originalStartTime?.date ?? (i.originalStartTime?.dateTime ? wallTime(i.originalStartTime.dateTime, zone) : []));
  if (!gone.length) return e;
  return { ...e, recurrence: [...e.recurrence, exLine(gone.map((w) => exValue(w.slice(0, 10), w)), Boolean(e.start.date), zone)] };
}

/** Google names an occurrence "<series>_20261215T090000Z" (or "_20261215"): its original start. */
function originalStart(id: string): string | undefined {
  const m = /_(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)Z)?$/.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}${m[4] ? `T${m[4]}:${m[5]}:${m[6]}Z` : ""}` : undefined;
}

/* Create ------------------------------------------------------------------------------------------------------------ */

export async function createEvent(u: CalendarUser, raw: CreateEventInput, deps: EventDeps = {}): Promise<EventResult> {
  const input = createEventSchema.parse(raw);
  const cal = await ownCalendar(u, input.calendarId, true);
  const zone = await zoneOf(u);
  const ctx = ctxOf(u);
  const res = await gfetch(ctx, `${calPath(cal)}?conferenceDataVersion=1&sendUpdates=none`, { method: "POST", json: createBody(input, zone) }, deps.cf);
  let g: GEvent | null;
  let fresh = true;
  if (res.status === 409) {
    // Save pressed twice or the browser retried: the event is already there, so read it instead of making another (logic 1).
    fresh = false;
    g = await getGoogle(ctx, cal, input.requestId, deps);
    if (!g) throw refused(res);
  } else if (!res.ok) {
    throw refused(res);
  } else {
    g = await readJson<GEvent>(res);
  }
  if (!g) throw new GoogleUnavailable();
  // Meet can finish a moment after insert: read again up to 3 times, a second apart (logic 5).
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let n = 0; n < 3 && input.addMeet && !meetUrl(g) && meetPending(g); n++) {
    await sleep(1000);
    g = (await getGoogle(ctx, cal, input.requestId, deps)) ?? g;
  }
  const row = await upsert(u, cal, g, true);
  const warning = fresh && input.guests.length ? await mailGuests(u, g, "REQUEST", zone, deps) : undefined;
  return { event: viewOf(cal, row), ...(warning ? { warning } : {}), ...(input.addMeet && !row.conferenceUrl ? { meetPending: true } : {}) };
}

/* Read -------------------------------------------------------------------------------------------------------------- */

export async function getEvent(u: CalendarUser, ref: { calendarId: string; eventId: string }): Promise<EventView> {
  const { cal, ev } = await ownEvent(u, ref, false);
  return viewOf(cal, ev);
}

/* Change ------------------------------------------------------------------------------------------------------------ */

const conflict = () => new MeetingError("CONFLICT", "This event changed in Google while you were editing. Your changes were not saved. Review the new version.");

/** Series master for "All events": the event id Google patches, and its etag from a fresh read. */
async function target(ctx: PlatformCtx, cal: CalRow, ev: EvRow, scope: Scope, deps: EventDeps): Promise<{ id: string; etag?: string; master: GEvent | null }> {
  if (scope === "all" && ev.recurringEventId) {
    const master = await getGoogle(ctx, cal, ev.recurringEventId, deps);
    if (!master) throw new MeetingError("NOT_FOUND", GONE);
    return { id: master.id, etag: master.etag, master };
  }
  return { id: ev.googleEventId, master: null };
}

/** After a patch: cache the answer; a 412 re-reads the event into the cache and says CONFLICT (logic 12). */
async function sendPatch(u: CalendarUser, cal: CalRow, ev: EvRow, id: string, body: Record<string, unknown>, etag: string | undefined, scope: Scope, deps: EventDeps) {
  const ctx = ctxOf(u);
  const res = await gfetch(ctx, `${calPath(cal)}/${eid(id)}?conferenceDataVersion=1&sendUpdates=none`, { method: "PATCH", json: body, headers: etag ? { "If-Match": etag } : undefined }, deps.cf);
  if (res.status === 412) {
    const fresh = await getGoogle(ctx, cal, ev.googleEventId, deps);
    if (fresh) await upsert(u, cal, fresh);
    throw conflict();
  }
  if (!res.ok) throw refused(res);
  const g = await readJson<GEvent>(res);
  if (!g) throw new GoogleUnavailable();
  if (scope === "all" && ev.recurringEventId) {
    // Every cached occurrence is stale now: read the calendar back at once, and this occurrence too so the answer is exact.
    const occ = await getGoogle(ctx, cal, ev.googleEventId, deps);
    await queueCalendarSync(cal.id, { backoffMs: INTERACTIVE_BACKOFF_MS, ...deps.cf, sleep: deps.sleep ?? deps.cf?.sleep });
    return { g: occ ?? g, mailed: g };
  }
  return { g, mailed: g };
}

const curOf = (r: EvRow) => ({ title: r.title, description: r.description, location: r.location, guests: r.attendees.filter((a) => !a.organizer && !a.self).map((a) => a.email.toLowerCase()), allDay: r.isAllDay, start: r.isAllDay ? r.startDate! : r.startsAt.toISOString(), end: r.isAllDay ? r.endDate! : r.endsAt.toISOString() });

export async function updateEvent(u: CalendarUser, ref: { calendarId: string; eventId: string }, rawPatch: EventPatch, scope: Scope, etag: string | undefined, deps: EventDeps = {}): Promise<EventResult> {
  const patch = patchEventSchema.parse(rawPatch);
  const { cal, ev } = await ownEvent(u, ref, true);
  if (!ev.canEdit) throw new MeetingError("FORBIDDEN", "You can't change this event.");
  const zone = await zoneOf(u);
  const body = patchBody(patch, curOf(ev), zone, ev.googleEventId.slice(0, 30));
  if (!Object.keys(body).length) return { event: viewOf(cal, ev) };
  const ctx = ctxOf(u);
  const t = await target(ctx, cal, ev, scope, deps);
  // Google replaces the whole guest list: send back what it holds for those who stay (their answer, "optional").
  let removed: string[] = [];
  if (body.attendees) {
    const now = t.master ?? (await getGoogle(ctx, cal, t.id, deps));
    const held = now?.attendees ?? [];
    const kept = (body.attendees as { email: string }[]).map((g) => held.find((a) => a.email.toLowerCase() === g.email.toLowerCase()) ?? g);
    const wanted = new Set(kept.map((a) => a.email.toLowerCase()));
    const fixed = held.filter((a) => (a.organizer || a.self) && !wanted.has(a.email.toLowerCase()));
    removed = held.filter((a) => !a.organizer && !a.self && !a.resource && !wanted.has(a.email.toLowerCase())).map((a) => a.email);
    body.attendees = [...fixed, ...kept];
    // Google keeps the number: a guest removed and added again must get one above the cancellation they received.
    const same = wanted.size === held.length && held.every((a) => wanted.has(a.email.toLowerCase()));
    if (!same) body.sequence = (now?.sequence ?? 0) + 1;
  }
  // A series patch changes the master; its own start/end are not the occurrence's, so a time change on "All events" is moved by the difference.
  const { g, mailed } = await sendPatch(u, cal, ev, t.id, t.master && (body.start || body.end) ? withRule(seriesTime(body, ev, t.master, cal), body, ev, t.master, cal) : body, t.etag ?? etag ?? ev.etag, scope, deps);
  const row = await upsert(u, cal, g);
  const timeOrText = "summary" in body || "start" in body || "location" in body || "attendees" in body;
  // `mailed` is the series for "All events" and the occurrence for "This event".
  let warning = timeOrText ? await mailGuests(u, await withSkipped(ctx, cal, mailed, deps), "REQUEST", zone, deps) : undefined;
  if (removed.length) warning = (await mailGuests(u, mailed, "CANCEL", zone, deps, removed)) ?? warning;
  return { event: viewOf(cal, row), ...(warning ? { warning } : {}) };
}

/** The same shift the person made to one occurrence, applied to the series master (which keeps its own date). */
function seriesTime(body: Record<string, unknown>, ev: EvRow, master: GEvent, cal: CalRow): Record<string, unknown> {
  type T = { date?: string; dateTime?: string; timeZone?: string };
  const zone = master.start?.timeZone ?? cal.timeZone;
  const s = body.start as T | undefined;
  const e = body.end as T | undefined;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const naive = (w: string) => Date.parse(`${w.length === 10 ? `${w}T00:00` : w}Z`);
  // Timed to all-day or back: the series moves by as many days as the occurrence did, from the series' own first day.
  if (s && e && master.start && Boolean(s.date) !== Boolean(master.start.date)) {
    const was = ev.isAllDay ? ev.startDate! : wallTime(ev.startsAt, zone).slice(0, 10);
    const first = master.start.date ?? wallTime(master.start.dateTime!, zone).slice(0, 10);
    const startDay = day(Date.parse(first) + Date.parse((s.date ?? s.dateTime!).slice(0, 10)) - Date.parse(was));
    if (s.date) return { ...body, start: { date: startDay }, end: { date: day(Date.parse(startDay) + Date.parse(e.date!) - Date.parse(s.date)) } };
    const at = `${startDay}T${s.dateTime!.slice(11)}`;
    const length = Date.parse(`${e.dateTime}Z`) - Date.parse(`${s.dateTime}Z`);
    return { ...body, start: { ...s, dateTime: at }, end: { ...e, dateTime: new Date(Date.parse(`${at}Z`) + length).toISOString().slice(0, 19) } };
  }
  // Moved by wall time in the series' zone, so a clock change between the two dates never shifts the hour.
  const wallOf = (v: string | number | Date) => wallTime(v, zone);
  const shift = (t: T | undefined, m: GEvent["start"], was: number): T | undefined => {
    if (!t || !m) return t;
    if (t.date) return m.date ? { date: day(Date.parse(m.date) + Date.parse(t.date) - was) } : t;
    if (!m.dateTime) return t;
    const now = zonedToUtc(t.dateTime!.slice(0, 16), t.timeZone ?? zone)?.getTime() ?? NaN;
    return { dateTime: new Date(naive(wallOf(m.dateTime)) + naive(wallOf(now)) - naive(wallOf(was))).toISOString().slice(0, 19), timeZone: zone };
  };
  const out = { ...body };
  if (out.start) out.start = shift(out.start as T, master.start, ev.isAllDay ? Date.parse(ev.startDate!) : ev.startsAt.getTime());
  if (out.end) out.end = shift(out.end as T, master.end, ev.isAllDay ? Date.parse(ev.endDate!) : ev.endsAt.getTime());
  return out;
}

/** The series' days (BYDAY, BYMONTHDAY), EXDATE and UNTIL follow its new start, in the same PATCH. */
function withRule(out: Record<string, unknown>, asked: Record<string, unknown>, ev: EvRow, master: GEvent, cal: CalRow): Record<string, unknown> {
  type T = { date?: string; dateTime?: string; timeZone?: string };
  const start = out.start as T | undefined;
  const end = out.end as T | undefined;
  if (!master.recurrence?.length || !master.start || !start || !end) return out;
  const zone = master.start.timeZone ?? cal.timeZone;
  const wall = (t: NonNullable<GEvent["start"]>) => t.date ?? (/[Z+]|-\d\d:\d\d$/.test(t.dateTime!) ? wallTime(t.dateTime!, zone) : t.dateTime!);
  const was = wall(master.start);
  const now = start.date ?? start.dateTime!;
  if (now === was) return out;
  const to = asked.start as T;
  const moved = to.date ?? wallTime(zonedToUtc(to.dateTime!.slice(0, 16), to.timeZone ?? zone)!, zone);
  const from = ev.isAllDay ? ev.startDate! : wallTime(ev.startsAt, zone);
  const rule = moveSeries(master.recurrence, was, now, from.slice(0, 10), moved.slice(0, 10), zone);
  if (!rule) throw new MeetingError("VALIDATION", "This series repeats on several days, so its day can't be changed here. Change it in Google Calendar.");
  const by = Date.parse(rule.start) - Date.parse(now.slice(0, 10));
  const on = (t: T): T => {
    const d = new Date(Date.parse((t.date ?? t.dateTime!).slice(0, 10)) + by).toISOString().slice(0, 10);
    return t.date ? { date: d } : { ...t, dateTime: `${d}${t.dateTime!.slice(10)}` };
  };
  const same = rule.lines.length === master.recurrence.length && rule.lines.every((l) => master.recurrence!.includes(l));
  return { ...out, start: on(start), end: on(end), ...(same ? {} : { recurrence: rule.lines }) };
}

/** Drag, resize or Change date (decision Q4). `previous` must still match the cache, or CONFLICT (nothing changes). */
export async function moveEvent(u: CalendarUser, ref: { calendarId: string; eventId: string }, move: MoveInput, scope: Scope, deps: EventDeps = {}): Promise<EventResult> {
  const { ev } = await ownEvent(u, ref, true);
  if (!ev.canEdit) throw new MeetingError("FORBIDDEN", "You can't change this event.");
  const cur = curOf(ev);
  const same = (a: { start: string; end: string | null; allDay: boolean }) => a.allDay === cur.allDay && (a.allDay ? a.start === cur.start && (a.end ?? nextDay(a.start)) === cur.end : Date.parse(a.start) === Date.parse(cur.start) && Date.parse(a.end ?? a.start) === Date.parse(cur.end));
  if (!same(move.previous)) throw new MeetingError("CONFLICT", "This event changed while you were moving it. Nothing was moved.");
  const end = move.end ?? (move.allDay ? nextDay(move.start) : new Date(Date.parse(move.start) + (ev.endsAt.getTime() - ev.startsAt.getTime())).toISOString());
  return updateEvent(u, ref, { when: { allDay: move.allDay, start: move.start, end } }, scope, undefined, deps);
}
const nextDay = (d: string) => new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10);

/* Delete ------------------------------------------------------------------------------------------------------------ */

/** Logic 14. Someone else's event is removed from the person's own calendar only. "Send" mails a CANCEL from the organiser's Gmail (decision 15). */
export async function deleteEvent(u: CalendarUser, ref: { calendarId: string; eventId: string }, scope: Scope, sendCancellation: boolean, deps: EventDeps = {}): Promise<{ warning?: string }> {
  const { cal, ev } = await ownEvent(u, ref, true);
  const ctx = ctxOf(u);
  const hasGuests = ev.attendees.some((a) => !a.self && !a.organizer && !a.resource);
  const organiser = isOrganizer(cal, ev);
  if (sendCancellation && organiser && hasGuests && !(await canSendMail(u))) throw new MeetingError("VALIDATION", "Reconnect Google to send cancellations from your email.");
  const id = scope === "all" && ev.recurringEventId ? ev.recurringEventId : ev.googleEventId;
  // Read first: the cancellation needs Google's current sequence number, and for a series its own start, zone and rule.
  const held = sendCancellation && organiser && hasGuests ? await getGoogle(ctx, cal, id, deps) : null;
  const res = await gfetch(ctx, `${calPath(cal)}/${eid(id)}?sendUpdates=none`, { method: "DELETE" }, deps.cf);
  if (!res.ok && res.status !== 404 && res.status !== 410) throw refused(res);
  const now = new Date();
  await db.update(ce).set({ deletedAt: now, updatedAt: now }).where(and(eq(ce.calendarId, cal.id), isNull(ce.deletedAt), id === ev.googleEventId ? eq(ce.googleEventId, id) : or(eq(ce.googleEventId, id), eq(ce.recurringEventId, id))));
  if (!(sendCancellation && organiser && hasGuests)) return {};
  const when = (d: Date, date: string | null) => (ev.isAllDay ? { date: date! } : { dateTime: d.toISOString() });
  const g: GEvent = { id: ev.googleEventId, iCalUID: ev.icalUid ?? undefined, summary: ev.title, description: ev.description ?? undefined, start: when(ev.startsAt, ev.startDate), end: when(ev.endsAt, ev.endDate), attendees: ev.attendees, hangoutLink: ev.conferenceUrl ?? undefined, recurringEventId: id === ev.googleEventId ? (ev.recurringEventId ?? undefined) : undefined };
  const warning = await mailGuests(u, { ...g, ...held }, "CANCEL", ev.timeZone, deps, undefined, true); // "Send cancellation" was ticked
  return warning ? { warning } : {};
}

/* Quick create ------------------------------------------------------------------------------------------------------ */

/** The calendar new events go to: the person's default if they still can write to it, else their primary, else the first writable one. */
export async function defaultCalendar(u: CalendarUser): Promise<CalRow | null> {
  const writable = await db.select().from(gc).where(and(eq(gc.userId, u.id), eq(gc.workspaceId, u.workspaceId), isNull(gc.deletedAt), eq(gc.isPushCalendar, false), inArray(gc.accessRole, ["owner", "writer"])));
  const [prefs] = await db.select().from(schema.calendarPrefs).where(eq(schema.calendarPrefs.userId, u.id));
  return writable.find((c) => c.id === prefs?.defaultEventCalendarId) ?? writable.find((c) => c.isPrimary) ?? writable[0] ?? null;
}
