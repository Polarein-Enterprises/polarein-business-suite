/*
 * 7.4 Team calendar (PBS-7.4.14, plan D17, decision 9). One day, one column per person, the viewer first.
 * Other people's schedules are read live from Google AS THE VIEWER (events.list on their primary calendar with the viewer's
 * token; free/busy when Google shares no details) and kept in memory for 60 s. Nothing about other people is stored: no
 * calendar_events or google_calendars row is read or written for anyone but the viewer's own connection (D8).
 * No "server-only": the db test loads this file (the action wrapper in calendar-team-actions.ts is the server entry).
 */
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { CalendarItemData } from "../../components/calendar/CalendarItem";
import { MAX_TEAM_PEOPLE } from "../../lib/calendar/config";
import type { Range } from "../../lib/calendar/contracts";
import { db, schema } from "../db";
import { MeetingError, type User } from "../meetings/core";
import { calendarFetch, type CalendarFetchDeps, INTERACTIVE_BACKOFF_MS } from "./google";

const { users, teamspaces, teamspaceMembers } = schema;

export const TEAM_CACHE_MS = 60_000;
export const TEAM_LIMIT = `The team calendar shows up to ${MAX_TEAM_PEOPLE} people, you included. Remove someone to add another.`;
export const TEAM_NOT_ALLOWED = "You can only add people in your organisation.";

type Viewer = Pick<User, "id" | "workspaceId" | "email" | "role">;
/** A table item with the people named in its Person columns (user ids). T5 fills `people`; until then no row is "due" for anyone. */
export type DueItem = CalendarItemData & { people?: string[] };
export type TeamDeps = { google?: CalendarFetchDeps; tableItems?: (user: never, range: Range) => Promise<{ items: DueItem[] }>; now?: () => number };
export type TeamColumn = { personId: string; name: string; items: CalendarItemData[]; /** Set when the schedule could not be read in full. */ note?: string };

const eligible = () => and(eq(users.active, true), isNull(users.removedAt), ne(users.role, "guest"));

/** People who can be on the Team calendar: this organisation, active, not removed, never guests. */
export async function teamPeople(user: Pick<Viewer, "workspaceId">, ids?: string[]) {
  return db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.workspaceId, user.workspaceId), eligible(), ids ? inArray(users.id, ids) : undefined))
    .orderBy(asc(users.name));
}

/** What the picker offers: those people, and the teamspaces the viewer can see (open, or one they are in) with their eligible members. */
export async function teamPicker(user: Viewer) {
  const mine = sql`exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaces.id} and m.user_id = ${user.id})`;
  const [people, spaces, members] = await Promise.all([
    teamPeople(user),
    db
      .select({ id: teamspaces.id, name: teamspaces.name })
      .from(teamspaces)
      .where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), or(eq(teamspaces.visibility, "open"), mine)))
      .orderBy(asc(teamspaces.name)),
    db
      .select({ teamspaceId: teamspaceMembers.teamspaceId, userId: teamspaceMembers.userId })
      .from(teamspaceMembers)
      .innerJoin(users, eq(users.id, teamspaceMembers.userId))
      .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
      .where(and(eq(teamspaces.workspaceId, user.workspaceId), eq(users.workspaceId, user.workspaceId), eligible(), ne(teamspaceMembers.role, "guest"))),
  ]);
  const byTs = new Map<string, string[]>();
  for (const m of members) byTs.set(m.teamspaceId, [...(byTs.get(m.teamspaceId) ?? []), m.userId]);
  return { people, teamspaces: spaces.map((t) => ({ ...t, memberIds: byTs.get(t.id) ?? [] })) };
}

/** The viewer first, then the chosen people in order. Refuses the 11th, guests, removed people and anyone outside the organisation. */
export async function resolveTeam(user: Viewer, personIds: string[]) {
  const others = [...new Set(personIds)].filter((id) => id !== user.id);
  if (others.length + 1 > MAX_TEAM_PEOPLE) throw new MeetingError("LIMIT", TEAM_LIMIT);
  const found = others.length ? await teamPeople(user, others) : [];
  if (found.length !== others.length) throw new MeetingError("FORBIDDEN", TEAM_NOT_ALLOWED);
  const [me] = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, user.id));
  const by = new Map(found.map((p) => [p.id, p]));
  return [me, ...others.map((id) => by.get(id)!)];
}

/** Offset of `zone` from UTC at `ms`, in ms. */
function offsetMs(ms: number, zone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
const midnight = (date: string, zone: string) => {
  const guess = Date.parse(`${date}T00:00:00Z`);
  return guess - offsetMs(guess - offsetMs(guess, zone), zone);
};
/** The day `date` ("2026-12-21") as instants in `zone`: from midnight to the next midnight (exclusive). */
export function dayRange(date: string, zone: string): Range {
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { from: new Date(midnight(date, zone)).toISOString(), to: new Date(midnight(next, zone)).toISOString() };
}

type GEvent = { id?: string; status?: string; summary?: string; visibility?: string; transparency?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string }; hangoutLink?: string; attendees?: { self?: boolean; responseStatus?: string }[] };

/** One Google event as a grid item. A private event with no title (Google hides it) is a Busy block. */
export function eventItem(personId: string, e: GEvent): CalendarItemData | null {
  const start = e.start?.dateTime ?? e.start?.date;
  const end = e.end?.dateTime ?? e.end?.date;
  if (!e.id || !start || e.status === "cancelled") return null;
  const allDay = !e.start?.dateTime;
  const id = `${personId}:${e.id}`;
  if (!e.summary && (e.visibility === "private" || e.visibility === "confidential")) return { id, kind: "busy", title: "Busy", start, end, allDay, colour: "gray", ref: { type: "busy" } };
  const declined = e.attendees?.some((a) => a.self && a.responseStatus === "declined");
  return { id, kind: "event", title: e.summary ?? "", start, end, allDay, colour: "blue", meet: Boolean(e.hangoutLink), tentative: e.attendees?.some((a) => a.self && a.responseStatus === "tentative"), declined };
}

async function googleDay(user: Viewer, person: { id: string; email: string }, range: Range, zone: string, deps: CalendarFetchDeps): Promise<{ items: CalendarItemData[]; note?: string }> {
  const ctx = { workspaceId: user.workspaceId, userId: user.id, email: user.email };
  const cal = person.id === user.id ? "primary" : encodeURIComponent(person.email);
  const q = new URLSearchParams({ timeMin: range.from, timeMax: range.to, singleEvents: "true", orderBy: "startTime", maxResults: "250", timeZone: zone });
  const quick = { backoffMs: INTERACTIVE_BACKOFF_MS, ...deps };
  const res = await calendarFetch(ctx, `/calendars/${cal}/events?${q}`, {}, quick);
  if (res.ok) {
    const body = (await res.json()) as { items?: GEvent[] };
    return { items: (body.items ?? []).map((e) => eventItem(person.id, e)).filter((x): x is CalendarItemData => x !== null) };
  }
  if (person.id === user.id) return { items: [], note: "Couldn't read your calendar." };
  // Google shares no details (403/404): ask for free/busy, which Google may still answer for this person.
  const fb = await calendarFetch(ctx, "/freeBusy", { method: "POST", json: { timeMin: range.from, timeMax: range.to, timeZone: zone, items: [{ id: person.email }] } }, quick);
  if (!fb.ok) return { items: [], note: "Their calendar isn't shared with you." };
  const data = (await fb.json()) as { calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }> };
  const c = data.calendars?.[person.email] ?? Object.values(data.calendars ?? {})[0];
  if (!c || c.errors?.length) return { items: [], note: "Their calendar isn't shared with you." };
  return { items: (c.busy ?? []).map((b, i) => ({ id: `${person.id}:busy:${i}`, kind: "busy" as const, title: "Busy", start: b.start, end: b.end, allDay: false, colour: "gray" as const, ref: { type: "busy" as const } })) };
}

// Other people's answers, per viewer, for 60 s. Memory only (D17); never written anywhere.
const cache = new Map<string, { at: number; value: { items: CalendarItemData[]; note?: string } }>();
export const clearTeamCache = () => cache.clear();

/** The Team calendar for one day. `fresh` skips the 60 s memory. */
export async function teamDay(user: Viewer, input: { date: string; personIds: string[]; zone: string; fresh?: boolean }, deps: TeamDeps = {}): Promise<{ range: Range; columns: TeamColumn[] }> {
  const team = await resolveTeam(user, input.personIds);
  const range = dayRange(input.date, input.zone);
  const now = (deps.now ?? Date.now)();
  const tableItems: NonNullable<TeamDeps["tableItems"]> = deps.tableItems ?? (async (u, r) => ((await import("./rows")).tableItemsInRange(u as never, r) as Promise<{ items: DueItem[] }>));
  // Due rows come through the viewer's own access (the sources are the viewer's), never a source of their own.
  const due = (await tableItems(user as never, range)).items;
  const columns = await Promise.all(
    team.map(async (p): Promise<TeamColumn> => {
      const key = `${user.id}|${p.id}|${input.date}|${input.zone}`;
      let hit = cache.get(key);
      if (!hit || input.fresh || now - hit.at > TEAM_CACHE_MS) {
        hit = { at: now, value: await googleDay(user, p, range, input.zone, deps.google ?? {}) };
        cache.set(key, hit);
        if (cache.size > 500) cache.delete(cache.keys().next().value!);
      }
      const rows = due.filter((i) => i.people?.includes(p.id)).map((i) => ({ ...i, id: `${p.id}:${i.id}`, people: undefined }));
      return { personId: p.id, name: p.name, items: [...rows, ...hit.value.items], note: hit.value.note };
    }),
  );
  return { range, columns };
}
