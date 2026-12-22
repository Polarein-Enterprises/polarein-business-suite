/*
 * 7.4 CA-9: which Google calendars a person shows, their colour, and the calendar new events go to. Every query is filtered by the
 * caller's own user id (and workspace), so nobody reads or changes another person's rows, whatever id the client sends.
 * No "server-only": the DB test imports this file directly.
 */
import { INTERACTIVE_BACKOFF_MS } from "./google";
import * as sync from "./sync";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { MAX_SHOWN_CALENDARS } from "../../lib/calendar/config";
import { db, schema } from "../db";
import type { CalendarColour } from "../db/schema";
import { MeetingError } from "../meetings/core";

const { googleCalendars: gc, calendarEvents, calendarPrefs } = schema;

export const COLOURS = ["gray", "blue", "pink", "olive", "teal", "green", "amber", "red", "purple", "orange"] as const satisfies readonly CalendarColour[];
export const LIMIT_MESSAGE = `Show up to ${MAX_SHOWN_CALENDARS} calendars. Turn one off first.`;
const NOT_FOUND = "This calendar isn't in your list.";

type Person = { id: string; workspaceId: string };
export type CalendarRow = typeof gc.$inferSelect;

/*
 * The Google side of turning a calendar on or off, from src/server/calendar/sync.ts. Tests pass fakes.
 */
export type SyncDeps = {
  fullSync: (cal: CalendarRow) => Promise<void>;
  startWatch: (cal: CalendarRow) => Promise<void>;
  stopWatch: (cal: CalendarRow) => Promise<void>;
  syncList: (person: Person) => Promise<void>;
};
// Every one of these is a person waiting on the side panel: fail soon, the background poll catches up.
const quick = { backoffMs: INTERACTIVE_BACKOFF_MS };
export const defaultSyncDeps: SyncDeps = {
  fullSync: async (cal) => void (await sync.syncCalendarEvents(cal.id, { full: true }, quick)),
  startWatch: async (cal) => void (await sync.startCalendarWatch(cal.id, quick)),
  stopWatch: (cal) => sync.stopCalendarWatch(cal.id, quick),
  syncList: async (person) => void (await sync.syncCalendarList(person.id, quick)),
};

export const shownPatch = z
  .object({ isShown: z.boolean().optional(), colourOverride: z.enum(COLOURS).nullable().optional() })
  .strict()
  .refine((p) => p.isShown !== undefined || p.colourOverride !== undefined, "Nothing to change.");
export const calendarIdSchema = z.string().uuid();

export type CalendarListItem = {
  id: string;
  name: string;
  /** The colour drawn: the person's override, else Google's. */
  colour: string;
  colourOverride: CalendarColour | null;
  group: "mine" | "other";
  isShown: boolean;
  isPush: boolean;
  isPrimary: boolean;
  writable: boolean;
  isDefault: boolean;
  syncState: "never" | "ok" | "error";
};

/** The caller's own row, or NOT_FOUND. The one place an id from the client is checked against its owner. */
async function ownRow(person: Person, id: string, q: typeof db = db): Promise<CalendarRow> {
  const [row] = await q.select().from(gc).where(and(eq(gc.id, id), eq(gc.userId, person.id), eq(gc.workspaceId, person.workspaceId), sql`${gc.deletedAt} is null`));
  if (!row) throw new MeetingError("NOT_FOUND", NOT_FOUND);
  return row;
}

const writable = (c: Pick<CalendarRow, "accessRole" | "isPushCalendar">) => (c.accessRole === "owner" || c.accessRole === "writer") && !c.isPushCalendar;

/** The side panel list: "My calendars" (owner) then "Other calendars", primary first, then by name. */
export async function listCalendars(person: Person): Promise<CalendarListItem[]> {
  const rows = await db.select().from(gc).where(and(eq(gc.userId, person.id), eq(gc.workspaceId, person.workspaceId), sql`${gc.deletedAt} is null`)).orderBy(asc(gc.name));
  const [prefs] = await db.select({ d: calendarPrefs.defaultEventCalendarId }).from(calendarPrefs).where(eq(calendarPrefs.userId, person.id));
  const fallback = rows.find((r) => r.isPrimary)?.id ?? null; // null default means the primary calendar
  const defaultId = prefs?.d && rows.some((r) => r.id === prefs.d) ? prefs.d : fallback;
  const items = rows.map<CalendarListItem>((r) => ({
    id: r.id,
    name: r.name,
    colour: r.colourOverride ?? r.googleColour,
    colourOverride: r.colourOverride,
    group: r.accessRole === "owner" ? "mine" : "other",
    isShown: r.isShown,
    isPush: r.isPushCalendar,
    isPrimary: r.isPrimary,
    writable: writable(r),
    isDefault: r.id === defaultId,
    syncState: r.syncState,
  }));
  const rank = (i: CalendarListItem) => (i.group === "mine" ? 0 : 1);
  return items.sort((a, b) => rank(a) - rank(b) || Number(b.isPrimary) - Number(a.isPrimary) || a.name.localeCompare(b.name));
}

/** Turn a calendar on or off, or set / reset its colour. Colour is only stored here, never sent to Google. */
export async function setCalendarShown(person: Person, calendarId: string, patch: z.infer<typeof shownPatch>, deps: SyncDeps = defaultSyncDeps): Promise<void> {
  const row = await ownRow(person, calendarId);
  if (patch.colourOverride !== undefined) await db.update(gc).set({ colourOverride: patch.colourOverride, updatedAt: new Date() }).where(and(eq(gc.id, row.id), eq(gc.userId, person.id)));
  if (patch.isShown === undefined || patch.isShown === row.isShown) return;

  if (!patch.isShown) {
    await deps.stopWatch(row).catch((e) => console.error("[calendar] stop watch", e instanceof Error ? e.message : e)); // Google drops it by itself at expiry
    await db.transaction(async (tx) => {
      await tx.delete(calendarEvents).where(eq(calendarEvents.calendarId, row.id));
      await tx.update(gc).set({ isShown: false, syncToken: null, windowStart: null, windowEnd: null, lastSyncedAt: null, syncState: "never", syncError: null, watchChannelId: null, watchResourceId: null, watchExpiresAt: null, updatedAt: new Date() }).where(and(eq(gc.id, row.id), eq(gc.userId, person.id)));
    });
    return;
  }

  if (row.isPushCalendar) throw new MeetingError("VALIDATION", "Shown through tables.");
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"cal-shown:" + person.id}))`); // two ticks at once cannot both pass the count
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(gc).where(and(eq(gc.userId, person.id), eq(gc.isShown, true), ne(gc.id, row.id), sql`${gc.deletedAt} is null`));
    if (n >= MAX_SHOWN_CALENDARS) throw new MeetingError("LIMIT", LIMIT_MESSAGE);
    await tx.update(gc).set({ isShown: true, updatedAt: new Date() }).where(and(eq(gc.id, row.id), eq(gc.userId, person.id)));
  });
  // Saved first: if Google fails now, the 3-minute poll picks the calendar up.
  try {
    await deps.fullSync({ ...row, isShown: true });
    await deps.startWatch({ ...row, isShown: true });
  } catch (e) {
    await db.update(gc).set({ syncState: "error", syncError: "Couldn't read this calendar yet. It will retry." }).where(and(eq(gc.id, row.id), eq(gc.userId, person.id)));
    if (e instanceof Error && "code" in e && e.code === "GOOGLE_RECONNECT") throw e;
    console.error("[calendar] first sync", e instanceof Error ? e.message : e);
  }
}

/** The calendar new events go to; null goes back to the primary calendar. Must be the person's own and writable. */
export async function setDefaultCalendar(person: Person, calendarId: string | null): Promise<void> {
  if (calendarId !== null) {
    const row = await ownRow(person, calendarId);
    if (!writable(row)) throw new MeetingError("VALIDATION", "Pick a calendar you can add events to.");
  }
  await db
    .insert(calendarPrefs)
    .values({ workspaceId: person.workspaceId, userId: person.id, defaultEventCalendarId: calendarId })
    .onConflictDoUpdate({ target: calendarPrefs.userId, set: { defaultEventCalendarId: calendarId, updatedAt: new Date() } });
}

/** "Refresh calendars": read the list again from Google (T1's syncCalendarList). */
export async function refreshCalendars(person: Person, deps: SyncDeps = defaultSyncDeps): Promise<void> {
  await deps.syncList(person);
}
