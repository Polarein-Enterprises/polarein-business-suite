/*
 * 7.4 Calendar: My day (PBS-7.4.13). One query function, nothing stored. Google events come only from the caller's own
 * cache (calendar_events joined to their own google_calendars, never anyone else's, Admin included); meetings through the
 * meetings visibility rule; table rows through the injected tableItemsInRange (T5), which applies the viewer's own access.
 * No "server-only" import so the DB test can run it; the action and the page pass the real row loader in.
 */
import { sql } from "drizzle-orm";
import type { CalendarItemData } from "../../components/calendar/CalendarItem";
import { ymdIn, type AgendaItem } from "../../lib/calendar/agenda";
import type { Range, SourceStatus } from "../../lib/calendar/contracts";
import { buildMyDay, overdueRange, undatedSince, type MyDay } from "../../lib/calendar/my-day";
import { resolveTimezone } from "../../lib/calendar/tz";
import { safeHref } from "../../lib/safe-url";
import { translator } from "../../i18n/translator";
import { localesFor } from "../recipient-words";
import { db } from "../db";
import { visibilityOf, visibleSql, workspaceMeta, type User } from "../meetings/core";
import { requireCalendarUser } from "./core";

export type MyDayDeps = {
  tableItems: (user: User, range: Range) => Promise<{ items: CalendarItemData[]; sources: SourceStatus[] }>;
  /** My rows with no date that changed since `since` (T5; the Person column includes me, the date is empty). Absent until T5 offers it. */
  undatedRows?: (user: User, since: Date) => Promise<AgendaItem[]>;
};
export type MyDayData = MyDay & { today: AgendaItem[]; date: string; timeZone: string; nowMs: number; problems: string[]; hasGoogle: boolean };

const isMeetUrl = (u: string | undefined) => {
  try {
    return !!u && new URL(u).hostname === "meet.google.com";
  } catch {
    return false;
  }
};

/** db.execute hands timestamps back as strings or Dates depending on the driver path. */
const iso = (v: Date | string) => new Date(v).toISOString();

type EventRow = { id: string; google_event_id: string; calendar_id: string; calendar_name: string; colour: string | null; title: string; is_all_day: boolean; starts_at: Date | string; ends_at: Date | string; start_date: string | null; end_date: string | null; status: string; conference_url: string | null; can_edit: boolean; recurring: boolean };
type MeetingRow = { external_event_id: string | null; id: string; title: string; held_at: Date | string; end_at: Date | string | null; platform: string; join_url: string | null; can_join: boolean };

export async function getMyDay(rawUser: User, deps: MyDayDeps, now = new Date()): Promise<MyDayData> {
  const user = requireCalendarUser(rawUser);
  const timeZone = resolveTimezone(user.settings["general.timezone"], (await workspaceMeta(user.workspaceId)).timeZone);
  const date = ymdIn(now, timeZone);
  // A day is at most 25 h long in any zone; read a day either side and let the pure rules cut at the viewer's midnight.
  const from = new Date(now.getTime() - 36 * 3600_000).toISOString();
  const to = new Date(now.getTime() + 36 * 3600_000).toISOString();

  const vis = await visibilityOf(user);
  const [events, meetings, rows] = await Promise.all([
    // Own calendars only; an event that is already a PBS meeting is drawn once, as the meeting (decision 3): gc.user_id is the caller, whatever the client sent. Declined events are not shown.
    db.execute<EventRow>(sql`
      select e.id, e.google_event_id, e.calendar_id, gc.name as calendar_name, gc.colour_override as colour, e.title, e.is_all_day, e.starts_at, e.ends_at,
        e.start_date::text as start_date, e.end_date::text as end_date, e.status, e.conference_url, e.can_edit, e.recurring_event_id is not null as recurring
      from calendar_events e join google_calendars gc on gc.id = e.calendar_id
      where gc.user_id = ${user.id} and gc.workspace_id = ${user.workspaceId} and e.workspace_id = ${user.workspaceId}
        and gc.is_shown and gc.deleted_at is null and e.deleted_at is null and e.my_response <> 'declined'
        and e.starts_at < ${to}::timestamptz and e.ends_at > ${from}::timestamptz
      order by e.starts_at limit 200`),
    // My meetings (owner or invited) that I can open; a teamspace's followable meetings are not "mine" and would flood the day.
    db.execute<MeetingRow>(sql`
      select m.id, m.external_event_id, p.title, m.held_at, coalesce(m.scheduled_end, m.ended_at) as end_at, m.platform,
        case when m.platform_status = 'ready' then m.join_url end as join_url, true as can_join
      from meetings m join pages p on p.id = m.id
      where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and m.status <> 'cancelled'
        and m.held_at < ${to}::timestamptz and coalesce(m.scheduled_end, m.ended_at, m.held_at + interval '1 hour') > ${from}::timestamptz
        and ${visibleSql(user, vis)}
        and (m.owner_user_id = ${user.id} or exists (select 1 from meeting_attendees a where a.meeting_id = m.id and a.user_id = ${user.id}))
      order by m.held_at limit 100`),
    deps.tableItems(user, overdueRange(date)),
  ]);
  const hasGoogle = [...events].length > 0 || (await hasShownCalendar(user));

  const sourceName = new Map(rows.sources.map((s) => [s.sourceId, s.name]));
  const meetingLine = translator((await localesFor(db, [user.id]))(user.id).language, "server.calendar")("meetingLine");
  const items: AgendaItem[] = [];
  // An event that is one of the meetings listed here is drawn once, as the meeting; a meeting this person doesn't see hides nothing.
  const asMeeting = new Set(meetings.map((m) => m.external_event_id));
  for (const e of events) {
    if (asMeeting.has(e.google_event_id)) continue;
    const joinUrl = safeHref(e.conference_url ?? undefined);
    items.push({
      id: `event:${e.id}`, kind: "event", title: e.title, allDay: e.is_all_day,
      start: e.is_all_day ? (e.start_date as string) : iso(e.starts_at),
      end: e.is_all_day ? (e.end_date as string) : iso(e.ends_at),
      colour: (e.colour as AgendaItem["colour"] | null) ?? "blue",
      meet: isMeetUrl(joinUrl), tentative: e.status === "tentative", editable: e.can_edit,
      joinUrl, sourceLine: e.calendar_name, ref: { type: "event", calendarId: e.calendar_id, eventId: e.id, recurring: e.recurring },
    });
  }
  for (const m of meetings) {
    const joinUrl = m.can_join ? safeHref(m.join_url ?? undefined) : undefined;
    items.push({
      id: `meeting:${m.id}`, kind: "meeting", title: m.title, allDay: false, start: iso(m.held_at),
      end: m.end_at ? iso(m.end_at) : new Date(Date.parse(iso(m.held_at)) + 3600_000).toISOString(), colour: "teal",
      meet: m.platform === "google_meet", joinUrl, sourceLine: meetingLine, ref: { type: "meeting", meetingId: m.id },
    });
  }
  for (const r of rows.items) {
    const done = (r as { done?: boolean | null }).done;
    const sid = r.ref?.type === "row" ? r.ref.sourceId : undefined;
    items.push({ ...r, done, sourceLine: (sid && sourceName.get(sid)) || undefined });
  }

  const undated = deps.undatedRows ? await deps.undatedRows(user, undatedSince(now)) : [];
  const day = buildMyDay({ items, undated, today: date, timeZone });
  const problems = rows.sources.filter((s) => s.state !== "ok" && s.state !== "truncated").map((s) => `${s.name ?? "A table"} could not load`);
  return { ...day, date, timeZone, nowMs: now.getTime(), problems, hasGoogle };
}

async function hasShownCalendar(user: User) {
  const r = await db.execute<{ n: number }>(sql`select count(*)::int as n from google_calendars where user_id = ${user.id} and workspace_id = ${user.workspaceId} and is_shown and deleted_at is null`);
  return [...r][0]?.n > 0;
}

