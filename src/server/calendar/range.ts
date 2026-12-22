/*
 * 7.4 Calendar page data (PBS-7.4.1): what one person sees in a date range, the page's setup and their prefs.
 * Everything is the CALLER's own: their cached Google events (never another person's, Admin included; filtered by
 * user_id in SQL), the planned PBS meetings they can open (the meetings visibility rule) and their table items
 * (rows.ts, through their own access). No "server-only" so db tests load it; the actions in calendar-actions.ts wrap it.
 */
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { CalendarItemData } from "../../components/calendar/CalendarItem";
import { isTimeZone } from "../../lib/appearance";
import { safeHref } from "../../lib/safe-url";
import { KIND_COLOUR, firstLine } from "../../lib/calendar/colour";
import { MAX_EVENTS_PER_RANGE, MAX_RANGE_DAYS } from "../../lib/calendar/config";
import type { ItemRef, Range, SourceStatus } from "../../lib/calendar/contracts";
import { resolveTimezone } from "../../lib/calendar/tz";
import { translator } from "../../i18n/translator";
import { localesFor } from "../recipient-words";
import { db, schema } from "../db";
import { visibilityOf, visibleSql, workspaceMeta, type User } from "../meetings/core";
import { requireCalendarUser } from "./core";

const { googleCalendars, calendarEvents, calendarPrefs, calendarWorkingHours, userConnections } = schema;

/* Range ------------------------------------------------------------------------------------------------- */

const DAY_MS = 86_400_000;
export const rangeSchema = z
  .object({ from: z.iso.datetime({ offset: true, message: "Pick a valid start." }), to: z.iso.datetime({ offset: true, message: "Pick a valid end." }) })
  .refine((r) => Date.parse(r.to) > Date.parse(r.from), "The range must end after it starts.")
  .refine((r) => Date.parse(r.to) - Date.parse(r.from) <= MAX_RANGE_DAYS * DAY_MS, `Pick at most ${MAX_RANGE_DAYS} days at a time.`);

export type ConnectionState = "none" | "ok" | "reconnect";
/** One shown Google calendar's sync state, for the status line popover. */
export type CalendarSyncInfo = { name: string; syncedAt: string | null; state: "never" | "ok" | "error"; error: string | null };
export type CalendarRange = {
  items: CalendarItemData[];
  /** A cap was hit (2,000 events, or a source's 1,000): the page shows the PRD banner. */
  truncated: boolean;
  /** The oldest sync time among the shown Google calendars; null before the first sync. */
  syncedAt: string | null;
  connection: ConnectionState;
  calendars: CalendarSyncInfo[];
  sources: SourceStatus[];
};

/** The person's Google connection: none, usable, or one that needs "Reconnect Google" (expired, revoked, or without the Calendar scope). */
async function connectionState(user: Pick<User, "id" | "workspaceId">): Promise<ConnectionState> {
  const [c] = await db.select({ status: userConnections.status, scopes: userConnections.scopes }).from(userConnections).where(and(eq(userConnections.workspaceId, user.workspaceId), eq(userConnections.userId, user.id), eq(userConnections.provider, "google")));
  if (!c) return "none";
  return c.status === "connected" && c.scopes.some((s) => s === "https://www.googleapis.com/auth/calendar") ? "ok" : "reconnect";
}

type TableItems = (user: User, range: Range) => Promise<{ items: CalendarItemData[]; sources: SourceStatus[] }>;
/** rows.ts is server-only (Next); loaded on demand so tests can hand in a fake. */
const defaultTableItems: TableItems = async (user, range) => (await import("./rows")).tableItemsInRange(user, range);

const isoOf = (d: Date) => d.toISOString();
const MEET = /(^|\.)meet\.google\.com$/i;
const hasMeet = (url: string | null) => {
  try {
    return !!url && MEET.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

export async function getCalendarRange(user: User, raw: unknown, deps: { tableItems?: TableItems } = {}): Promise<CalendarRange> {
  requireCalendarUser(user);
  const range = rangeSchema.parse(raw);
  const from = new Date(range.from);
  const to = new Date(range.to);
  const prefs = await prefsOf(user);
  const [connection, [taskPref], cals] = await Promise.all([
    connectionState(user),
    db.select({ id: calendarPrefs.taskSourceId }).from(calendarPrefs).where(eq(calendarPrefs.userId, user.id)),
    // Only this person's own calendars, only the ones they show (user_id comes from the session, never the client).
    db.select().from(googleCalendars).where(and(eq(googleCalendars.userId, user.id), eq(googleCalendars.workspaceId, user.workspaceId), eq(googleCalendars.isShown, true), isNull(googleCalendars.deletedAt))),
  ]);
  const byId = new Map(cals.map((c) => [c.id, c]));

  const events = cals.length
    ? await db
        .select()
        .from(calendarEvents)
        .where(
          and(
            inArray(calendarEvents.calendarId, [...byId.keys()]),
            eq(calendarEvents.workspaceId, user.workspaceId),
            isNull(calendarEvents.deletedAt),
            lt(calendarEvents.startsAt, to),
            // A zero-length event at the very start still counts.
            sql`(${calendarEvents.endsAt} > ${from.toISOString()}::timestamptz or ${calendarEvents.startsAt} >= ${from.toISOString()}::timestamptz)`,
            prefs.showDeclined ? undefined : sql`${calendarEvents.myResponse} <> 'declined'`,
          ),
        )
        .orderBy(asc(calendarEvents.startsAt), asc(calendarEvents.id))
        .limit(MAX_EVENTS_PER_RANGE + 1)
    : [];
  let truncated = events.length > MAX_EVENTS_PER_RANGE;
  const shownEvents = events.slice(0, MAX_EVENTS_PER_RANGE);

  // PBS meetings in range, planned and held (not cancelled), that the person can open; one that already has a cached event is drawn once, as the meeting.
  const vis = await visibilityOf(user);
  const meetingRows = await db.execute<{ id: string; title: string; held_at: Date; scheduled_end: Date | null; ended_at: Date | null; external_event_id: string | null; join_url: string | null; summary: string | null }>(sql`
    select m.id, p.title, m.held_at, m.scheduled_end, m.ended_at, m.external_event_id,
      -- the notes' first line only for the owner and attendees, like the call link; read as stored, never generated here
      case when m.owner_user_id = ${user.id} or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id}) then (select coalesce(nullif(s.tldr, ''), s.overview) from meeting_summaries s where s.meeting_id = m.id and s.is_current and s.status = 'ready' limit 1) end as summary,
      -- the call link only for the owner and attendees (share scopes may hide it from others)
      case when m.platform_status = 'ready' and (m.owner_user_id = ${user.id} or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id})) then m.join_url end as join_url
    from meetings m join pages p on p.id = m.id
    where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and m.status <> 'cancelled'
      -- a recording or processing state left over from days ago is stuck, not a meeting to show
      and not (m.status in ('recording', 'paused', 'processing') and m.held_at < now() - interval '1 day')
      and m.held_at < ${to.toISOString()}::timestamptz
      and (m.held_at >= ${from.toISOString()}::timestamptz or coalesce(m.scheduled_end, m.ended_at) > ${from.toISOString()}::timestamptz)
      and ${visibleSql(user, vis)}
    order by m.held_at, m.id limit 500`);
  const meetings = [...meetingRows];
  const meetingEventIds = new Set(meetings.map((m) => m.external_event_id).filter((x): x is string => !!x));

  const meetingLine = translator((await localesFor(db, [user.id]))(user.id).language, "server.calendar")("meetingLine");
  const items: CalendarItemData[] = [];
  for (const e of shownEvents) {
    if (meetingEventIds.has(e.googleEventId)) continue;
    const cal = byId.get(e.calendarId)!;
    const ref: ItemRef = { type: "event", calendarId: cal.id, eventId: e.id, recurring: e.recurringEventId !== null };
    items.push({
      id: `event:${e.id}`,
      kind: "event",
      title: e.title,
      start: e.isAllDay && e.startDate ? e.startDate : isoOf(e.startsAt),
      end: e.isAllDay && e.endDate ? e.endDate : isoOf(e.endsAt),
      allDay: e.isAllDay,
      colour: cal.colourOverride ?? KIND_COLOUR.event,
      meet: hasMeet(e.conferenceUrl),
      tentative: e.status === "tentative" || e.myResponse === "tentative",
      declined: e.myResponse === "declined",
      editable: e.canEdit && (cal.accessRole === "owner" || cal.accessRole === "writer"),
      joinUrl: safeHref(e.conferenceUrl),
      sourceLine: cal.name,
      ref,
    });
  }
  for (const m of meetings) {
    const start = new Date(m.held_at);
    items.push({
      id: `meeting:${m.id}`,
      kind: "meeting",
      title: m.title,
      start: isoOf(start),
      // a held meeting with no planned end draws at least 30 minutes, so its block (and summary line) stays readable
      end: isoOf(new Date(m.scheduled_end ?? Math.max(m.ended_at ? new Date(m.ended_at).getTime() : 0, start.getTime() + 30 * 60_000))),
      allDay: false,
      colour: KIND_COLOUR.meeting,
      summary: firstLine(m.summary),
      joinUrl: safeHref(m.join_url),
      sourceLine: meetingLine,
      ref: { type: "meeting", meetingId: m.id },
    });
  }

  // Table items come through their own access rules (rows.ts); a failure there never hides the rest.
  let sources: SourceStatus[] = [];
  try {
    const t = await (deps.tableItems ?? defaultTableItems)(user, { from: range.from, to: range.to });
    // The person's task table draws in the task colour; every other table source keeps the colour picked for it.
    items.push(...t.items.map((i) => (taskPref?.id && i.ref?.type === "row" && i.ref.sourceId === taskPref.id ? { ...i, colour: KIND_COLOUR.task } : i)));
    sources = t.sources;
    if (t.sources.some((s) => s.state === "truncated")) truncated = true;
  } catch (e) {
    console.error("[calendar] table items", e instanceof Error ? e.message : e);
  }

  const synced = cals.map((c) => c.lastSyncedAt).filter((d): d is Date => !!d);
  return {
    items,
    truncated,
    syncedAt: synced.length && synced.length === cals.length ? isoOf(new Date(Math.min(...synced.map((d) => d.getTime())))) : null,
    connection,
    calendars: cals.map((c) => ({ name: c.name, syncedAt: c.lastSyncedAt ? isoOf(c.lastSyncedAt) : null, state: c.syncState, error: c.syncError })),
    sources,
  };
}

/* Prefs and setup ------------------------------------------------------------------------------------------ */

export type CalendarPrefs = { defaultView: "day" | "week" | "month" | "agenda"; weekStartsOn: 0 | 1; showWeekends: boolean; showDeclined: boolean; secondaryTimezone: string | null };
export type WorkingDay = { weekday: number; isWorking: boolean; startTime: string; endTime: string };
export type CalendarSetup = {
  prefs: CalendarPrefs;
  /** The zone the page draws in: the person's own, else the workspace's. */
  timeZone: string;
  connection: ConnectionState;
  /** Whether the person shows at least one Google calendar (false with a connection means the first sync is still running). */
  hasCalendars: boolean;
  workingHours: WorkingDay[];
};

/** Mon to Fri, 10:00 to 18:30 (the schema's defaults); Saturday and Sunday off. */
const DEFAULT_HOURS: WorkingDay[] = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, isWorking: weekday >= 1 && weekday <= 5, startTime: "10:00", endTime: "18:30" }));

/** The person's prefs row, made on first use with the defaults, plus their seven working-hours rows. Safe to call twice. */
export async function ensureCalendarDefaults(user: User) {
  requireCalendarUser(user);
  await db.insert(calendarPrefs).values({ workspaceId: user.workspaceId, userId: user.id }).onConflictDoNothing();
  await db.insert(calendarWorkingHours).values(DEFAULT_HOURS.map((d) => ({ workspaceId: user.workspaceId, userId: user.id, weekday: d.weekday, isWorking: d.isWorking, startTime: d.startTime, endTime: d.endTime }))).onConflictDoNothing();
}

async function prefsOf(user: User): Promise<CalendarPrefs> {
  const [p] = await db.select().from(calendarPrefs).where(eq(calendarPrefs.userId, user.id));
  return {
    defaultView: p?.defaultView ?? "week",
    weekStartsOn: p?.weekStartsOn === 0 ? 0 : 1,
    showWeekends: p?.showWeekends ?? true,
    showDeclined: p?.showDeclined ?? false,
    secondaryTimezone: p?.secondaryTimezone && isTimeZone(p.secondaryTimezone) ? p.secondaryTimezone : null,
  };
}

export async function getCalendarSetup(user: User): Promise<CalendarSetup> {
  requireCalendarUser(user);
  await ensureCalendarDefaults(user);
  const [prefs, connection, shown, hours, ws] = await Promise.all([
    prefsOf(user),
    connectionState(user),
    db.select({ id: googleCalendars.id }).from(googleCalendars).where(and(eq(googleCalendars.userId, user.id), eq(googleCalendars.isShown, true), isNull(googleCalendars.deletedAt))).limit(1),
    db.select().from(calendarWorkingHours).where(eq(calendarWorkingHours.userId, user.id)),
    workspaceMeta(user.workspaceId),
  ]);
  const workingHours = DEFAULT_HOURS.map((d) => {
    const h = hours.find((x) => x.weekday === d.weekday);
    return h ? { weekday: d.weekday, isWorking: h.isWorking, startTime: h.startTime.slice(0, 5), endTime: h.endTime.slice(0, 5) } : d;
  });
  return { prefs, timeZone: resolveTimezone(user.settings["general.timezone"], ws.timeZone), connection, hasCalendars: shown.length > 0, workingHours };
}

export const prefsSchema = z
  .object({
    defaultView: z.enum(["day", "week", "month", "agenda"]),
    weekStartsOn: z.union([z.literal(0), z.literal(1)]),
    showWeekends: z.boolean(),
    showDeclined: z.boolean(),
    secondaryTimezone: z.string().trim().max(64).refine(isTimeZone, "Use a time zone like Europe/London.").nullable(),
  })
  .partial()
  .strict();

/** Changes the person's own calendar prefs (week start, weekends, declined, last view, second zone). Only the keys sent change. */
export async function updateCalendarPrefs(user: User, raw: unknown): Promise<CalendarPrefs> {
  requireCalendarUser(user);
  const patch = prefsSchema.parse(raw);
  await ensureCalendarDefaults(user);
  if (Object.keys(patch).length) await db.update(calendarPrefs).set({ ...patch, updatedAt: new Date() }).where(eq(calendarPrefs.userId, user.id));
  return prefsOf(user);
}

/* Refresh ------------------------------------------------------------------------------------------------- */

/** The one Refresh (decision 12): re-reads the calendar list, then each shown calendar's events (incremental). */
export async function syncNow(user: User, deps: import("./sync").SyncDeps = {}): Promise<void> {
  const sync = await import("./sync"); // loaded lazily: it pulls in the Google client, which unit tests never need
  const { INTERACTIVE_BACKOFF_MS } = await import("./google");
  const quick = { backoffMs: INTERACTIVE_BACKOFF_MS, ...deps }; // a person is waiting
  await sync.syncCalendarList(user.id, quick);
  const shown = await db
    .select({ id: schema.googleCalendars.id })
    .from(schema.googleCalendars)
    .where(and(eq(schema.googleCalendars.userId, user.id), eq(schema.googleCalendars.isShown, true), isNull(schema.googleCalendars.deletedAt)));
  for (const c of shown) await sync.syncCalendarEvents(c.id, { full: false }, quick);
}

export async function refreshCalendarNow(user: User): Promise<{ refreshedAt: string }> {
  requireCalendarUser(user);
  if ((await connectionState(user)) === "none") return { refreshedAt: new Date().toISOString() };
  await syncNow(user);
  return { refreshedAt: new Date().toISOString() };
}
