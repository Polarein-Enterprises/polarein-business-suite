/*
 * 7.4 Calendar, inbound (PBS-7.4.1 server half, PBS-7.4.7): Google events into the cache (build plan CA-1/CA-7 logic).
 * Every Google call goes through calendarFetch; `deps` injects fetch, sleep, clock so tests never touch the network or wait.
 * No "server-only": the collab process (server/calendar-sync.ts) loads this too. Every write is an upsert keyed on Google's ids,
 * so running a sync twice, or two workers at once, leaves the same rows.
 */
import { createHmac, randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { safeEqual } from "../../lib/auth";
import { mapGoogleEvent, type GoogleEvent } from "../../lib/calendar/map-event";
import { autologinEmail, pollMinutes, WINDOW_DAYS_AHEAD, WINDOW_DAYS_BACK, webhookUrl } from "../../lib/calendar/config";
import { assertStrongSecret } from "../../lib/secret-check";
import { db, schema } from "../db";
import type { PlatformCtx } from "../meetings/platforms";
import { BACKOFF_MS, calendarFetch, GoogleReconnect, GoogleUnavailable, type CalendarFetchDeps } from "./google";
import { translator } from "../../i18n/translator";
import { localesFor } from "../recipient-words";
import { setWorkspace } from "../db/tenant";

const { googleCalendars: gc, calendarEvents: ce, userConnections: uc, users, calendarPushCalendars: pushCals, notifications, pages } = schema;
const DAY = 86_400_000;

/** `workspaceId` limits the worker passes to one workspace: DB tests set it so they never touch a real person's calendar. */
export type SyncDeps = CalendarFetchDeps & { now?: () => Date; workspaceId?: string };
const scoped = (d: SyncDeps, col: string) => (d.workspaceId ? sql.raw(` and ${col} = '${d.workspaceId.replace(/[^0-9a-f-]/gi, "")}'::uuid`) : sql``);
const nowOf = (d: SyncDeps) => (d.now ?? (() => new Date()))();
const sleepOf = (d: SyncDeps) => d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
export type SyncResult = { status: "synced" | "skipped" | "error"; mode?: "full" | "incremental"; events?: number; error?: string };

type CalRow = typeof gc.$inferSelect;
type ConnRow = typeof uc.$inferSelect;

/** The person the calendar belongs to, with their Google connection: the ctx every Google call needs. */
async function loadOwner(userId: string): Promise<{ ctx: PlatformCtx; conn: ConnRow; active: boolean } | null> {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  const [conn] = await db.select().from(uc).where(and(eq(uc.userId, userId), eq(uc.provider, "google")));
  if (!u || !conn) return null;
  return { ctx: { workspaceId: u.workspaceId, userId: u.id, email: u.email }, conn, active: u.active && !u.removedAt };
}

/* Google calls with the rate-limit retry (403 rateLimitExceeded is not a 429, so calendarFetch hands it back) ---------- */

const RATE_REASONS = ["rateLimitExceeded", "userRateLimitExceeded"];
async function googleJson(ctx: PlatformCtx, path: string, deps: SyncDeps, init: Parameters<typeof calendarFetch>[2] = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const waits = deps.backoffMs ?? BACKOFF_MS;
  for (let attempt = 0; attempt <= waits.length; attempt++) {
    const res = await calendarFetch(ctx, path, init, deps);
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      /* not JSON: leave empty */
    }
    const reasons = ((body.error as { errors?: { reason?: string }[] } | undefined)?.errors ?? []).map((e) => e.reason ?? "");
    if (res.status === 403 && reasons.some((r) => RATE_REASONS.includes(r))) {
      if (attempt < waits.length) await sleepOf(deps)(waits[attempt]);
      continue;
    }
    return { status: res.status, body };
  }
  throw new GoogleUnavailable();
}

/* Inbox alert: one per revoked connection ------------------------------------------------------------------------ */

/**
 * "Your Google connection needs to be renewed" (D14). The Inbox lists notifications by page, so the alert hangs on a page the
 * person owns; the source id carries the connection and its connected_at, so it is one alert per lost connection (the primary
 * key (user_id, source_id) swallows the repeats) and a new one only after they reconnect and lose it again.
 */
export async function alertReconnect(conn: Pick<ConnRow, "id" | "userId" | "workspaceId" | "connectedAt">): Promise<void> {
  const [page] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.workspaceId, conn.workspaceId), eq(pages.ownerId, conn.userId), isNull(pages.deletedAt))).limit(1);
  if (!page) return; // nothing of theirs to hang it on; the Reconnect banner on the Calendar page still shows
  const locale = await localesFor(db, [conn.userId]);
  const t = translator(locale(conn.userId).language, "server.google");
  await db
    .insert(notifications)
    .values({
      workspaceId: conn.workspaceId,
      userId: conn.userId,
      actorId: null,
      pageId: page.id,
      kind: "reminder",
      sourceId: `calendar-reconnect:${conn.id}:${conn.connectedAt.getTime()}`,
      detail: { subject: t("renew"), message: t("reconnectInSettings"), label: "Google Calendar", href: "/settings/connected-apps" } as never,
    })
    .onConflictDoNothing();
}

/** Marks every calendar of the connection as needing a reconnect (cache stays, greyed on the page) and sends the one alert. */
async function handleReconnect(userId: string, now: Date) {
  const owner = await loadOwner(userId);
  if (!owner) return;
  await db.update(gc).set({ syncState: "error", syncError: "Reconnect Google to refresh your events.", updatedAt: now }).where(and(eq(gc.userId, userId), isNull(gc.deletedAt)));
  await alertReconnect(owner.conn);
}

/* Calendar list -------------------------------------------------------------------------------------------------- */

type ListItem = { id: string; summary?: string; summaryOverride?: string; description?: string; timeZone?: string; backgroundColor?: string; accessRole?: string; primary?: boolean; deleted?: boolean };
const ROLE: Record<string, CalRow["accessRole"]> = { owner: "owner", writer: "writer", reader: "reader", freeBusyReader: "free_busy_reader" };

/** CA-1 logic 1. Returns the ids of calendars that are shown but have never been read, for the caller to sync. */
export async function syncCalendarList(userId: string, deps: SyncDeps = {}): Promise<{ calendars: number; needFirstSync: string[] }> {
  const owner = await loadOwner(userId);
  if (!owner) return { calendars: 0, needFirstSync: [] };
  const items: ListItem[] = [];
  let pageToken: string | undefined;
  do {
    const q = new URLSearchParams({ maxResults: "250", minAccessRole: "freeBusyReader" });
    if (pageToken) q.set("pageToken", pageToken);
    const r = await googleJson(owner.ctx, `/users/me/calendarList?${q}`, deps);
    if (r.status !== 200) throw new Error(`calendarList answered ${r.status}`);
    items.push(...((r.body.items as ListItem[] | undefined) ?? []).filter((i) => i.id && !i.deleted));
    pageToken = r.body.nextPageToken as string | undefined;
  } while (pageToken);

  const now = nowOf(deps);
  const firstRun = (await db.select({ id: gc.id }).from(gc).where(eq(gc.userId, userId)).limit(1)).length === 0;
  const pushIds = new Set((await db.select({ g: pushCals.googleId }).from(pushCals).where(and(eq(pushCals.workspaceId, owner.ctx.workspaceId), isNull(pushCals.deletedAt)))).map((r) => r.g));
  const seen = items.map((i) => i.id);

  await db.transaction(async (tx) => {
    for (const i of items) {
      const isPush = pushIds.has(i.id);
      const v = { name: (i.summaryOverride || i.summary || i.id).slice(0, 255), description: i.description?.slice(0, 2000) ?? null, timeZone: i.timeZone || "UTC", googleColour: i.backgroundColor || "#4285F4", accessRole: ROLE[i.accessRole ?? ""] ?? "reader", isPrimary: i.primary === true, isPushCalendar: isPush };
      await tx
        .insert(gc)
        .values({ workspaceId: owner.ctx.workspaceId, userId, connectionId: owner.conn.id, googleId: i.id, ...v, isShown: firstRun && i.primary === true && !isPush })
        // is_shown is the person's choice: only the very first run sets it, and a push calendar is never shown (never both).
        .onConflictDoUpdate({ target: [gc.userId, gc.googleId], set: { ...v, connectionId: owner.conn.id, deletedAt: null, updatedAt: now, ...(isPush ? { isShown: false } : {}) } });
    }
    // Calendars that disappeared: soft-delete and drop their cached events.
    const gone = await tx
      .select({ id: gc.id })
      .from(gc)
      .where(and(eq(gc.userId, userId), isNull(gc.deletedAt), seen.length ? notInArray(gc.googleId, seen) : sql`true`));
    if (gone.length) {
      const ids = gone.map((g) => g.id);
      await tx.delete(ce).where(inArray(ce.calendarId, ids));
      await tx.update(gc).set({ deletedAt: now, isShown: false, syncToken: null, updatedAt: now }).where(inArray(gc.id, ids));
    }
  });

  const need = await db.select({ id: gc.id }).from(gc).where(and(eq(gc.userId, userId), eq(gc.isShown, true), isNull(gc.deletedAt), isNull(gc.lastSyncedAt)));
  return { calendars: items.length, needFirstSync: need.map((n) => n.id) };
}

/* Events ---------------------------------------------------------------------------------------------------------- */

type EventsPage = { items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string };

/** CA-1 logic 2-4, 9, 13. Never throws for Google trouble: the result says what happened and the calendar row records errors. */
export async function syncCalendarEvents(calendarId: string, opts: { full?: boolean } = {}, deps: SyncDeps = {}): Promise<SyncResult> {
  const [cal] = await db.select().from(gc).where(eq(gc.id, calendarId));
  if (!cal || cal.deletedAt || !cal.isShown) return { status: "skipped" };
  const owner = await loadOwner(cal.userId);
  if (!owner || !owner.active || owner.conn.status !== "connected") return { status: "skipped" };
  const now = nowOf(deps);
  let full = opts.full === true || !cal.syncToken;
  try {
    for (;;) {
      const r = await runPages(cal, owner, full, now, deps);
      if (r === "gone") {
        full = true; // 410: the token is too old; read everything again, no error shown
        continue;
      }
      return { status: "synced", mode: full ? "full" : "incremental", events: r };
    }
  } catch (e) {
    if (e instanceof GoogleReconnect) {
      await handleReconnect(cal.userId, now);
      return { status: "error", error: "RECONNECT" };
    }
    const message = (e instanceof GoogleUnavailable ? "Google isn't answering." : e instanceof Error ? e.message : "Sync failed.").slice(0, 500);
    console.error("[calendar-sync]", calendarId, message);
    await db.update(gc).set({ syncState: "error", syncError: message, updatedAt: now }).where(eq(gc.id, calendarId));
    return { status: "error", error: message };
  }
}

async function runPages(cal: CalRow, owner: NonNullable<Awaited<ReturnType<typeof loadOwner>>>, full: boolean, now: Date, deps: SyncDeps): Promise<number | "gone"> {
  const windowStart = new Date(now.getTime() - WINDOW_DAYS_BACK * DAY);
  const windowEnd = new Date(now.getTime() + WINDOW_DAYS_AHEAD * DAY);
  const ctxMap = { calendarGoogleId: cal.googleId, calendarTimeZone: cal.timeZone, accessRole: cal.accessRole, selfEmail: owner.conn.accountEmail ?? owner.ctx.email };
  const seenIds = new Set<string>();
  let pageToken: string | undefined;
  let total = 0;
  for (;;) {
    // Google refuses time limits together with a sync token.
    const q = new URLSearchParams({ maxResults: "250", showDeleted: "true", singleEvents: "true" });
    if (full) {
      q.set("timeMin", windowStart.toISOString());
      q.set("timeMax", windowEnd.toISOString());
    } else q.set("syncToken", cal.syncToken!);
    if (pageToken) q.set("pageToken", pageToken);
    const r = await googleJson(owner.ctx, `/calendars/${encodeURIComponent(cal.googleId)}/events?${q}`, deps);
    if (r.status === 410) {
      if (!full) return "gone";
      throw new Error("Google could not list this calendar (410).");
    }
    if (r.status !== 200) throw new Error(r.status === 404 ? "This calendar is no longer available in Google." : `Google answered ${r.status}.`);
    const body = r.body as EventsPage;
    const last = !body.nextPageToken;
    // One page, one transaction; the token and the full-sync sweep ride in the last page's transaction (a crash re-reads, never skips).
    await db.transaction(async (tx) => {
      const rows = [];
      const cancelled: string[] = [];
      for (const g of body.items ?? []) {
        const m = mapGoogleEvent(g, ctxMap);
        if (m.kind === "deleted") {
          cancelled.push(m.googleEventId);
          seenIds.add(m.googleEventId);
        } else if (m.kind === "event") {
          rows.push({ ...m.row, workspaceId: cal.workspaceId, calendarId: cal.id });
          seenIds.add(m.row.googleEventId);
        }
      }
      for (let i = 0; i < rows.length; i += 100) {
        await tx
          .insert(ce)
          .values(rows.slice(i, i + 100))
          .onConflictDoUpdate({
            target: [ce.calendarId, ce.googleEventId],
            // created_in_app and our own created_at are not Google's to change.
            set: {
              icalUid: sql`excluded.ical_uid`, recurringEventId: sql`excluded.recurring_event_id`, title: sql`excluded.title`, description: sql`excluded.description`, location: sql`excluded.location`,
              isAllDay: sql`excluded.is_all_day`, startsAt: sql`excluded.starts_at`, endsAt: sql`excluded.ends_at`, startDate: sql`excluded.start_date`, endDate: sql`excluded.end_date`,
              timeZone: sql`excluded.time_zone`, status: sql`excluded.status`, myResponse: sql`excluded.my_response`, attendees: sql`excluded.attendees`, organizerEmail: sql`excluded.organizer_email`,
              creatorEmail: sql`excluded.creator_email`, conferenceUrl: sql`excluded.conference_url`, htmlLink: sql`excluded.html_link`, visibility: sql`excluded.visibility`, colorId: sql`excluded.color_id`,
              canEdit: sql`excluded.can_edit`, etag: sql`excluded.etag`, googleUpdatedAt: sql`excluded.google_updated_at`, deletedAt: null, updatedAt: now,
            },
          });
      }
      if (cancelled.length) await tx.update(ce).set({ deletedAt: now, updatedAt: now }).where(and(eq(ce.calendarId, cal.id), inArray(ce.googleEventId, cancelled), isNull(ce.deletedAt)));
      total += rows.length;
      if (last) {
        if (full) {
          // Rows in the window that Google no longer returns are gone in Google too.
          const ids = [...seenIds];
          await tx
            .update(ce)
            .set({ deletedAt: now, updatedAt: now })
            .where(and(eq(ce.calendarId, cal.id), isNull(ce.deletedAt), sql`${ce.endsAt} >= ${windowStart.toISOString()}::timestamptz and ${ce.startsAt} <= ${windowEnd.toISOString()}::timestamptz`, ids.length ? notInArray(ce.googleEventId, ids) : sql`true`));
        }
        await tx
          .update(gc)
          .set({ syncToken: body.nextSyncToken ?? null, ...(full ? { windowStart, windowEnd } : {}), lastSyncedAt: now, syncState: "ok", syncError: null, updatedAt: now })
          .where(eq(gc.id, cal.id));
      }
    });
    if (last) return total;
    pageToken = body.nextPageToken;
  }
}

/* One sync per calendar at a time in this process; ten notifications in a second cause one sync and one follow-up ------- */

const running = new Map<string, { again: boolean }>();
export function queueCalendarSync(calendarId: string, deps: SyncDeps = {}): Promise<void> {
  const cur = running.get(calendarId);
  if (cur) {
    cur.again = true;
    return Promise.resolve();
  }
  const slot = { again: false };
  running.set(calendarId, slot);
  return (async () => {
    try {
      do {
        slot.again = false;
        await syncCalendarEvents(calendarId, {}, deps);
      } while (slot.again);
    } catch (e) {
      console.error("[calendar-sync] queued sync", e instanceof Error ? e.message : e);
    } finally {
      running.delete(calendarId);
    }
  })();
}

/* Watches (Google push notifications) ------------------------------------------------------------------------------ */

const secret = () => assertStrongSecret("APP_SECRET", process.env.APP_SECRET);
/** The channel token Google sends back: HMAC of workspace and channel, so a token cannot be replayed on another workspace's address. */
export const watchToken = (workspaceId: string, channelId: string) => createHmac("sha256", secret()).update(`calendar-watch:${workspaceId}:${channelId}`).digest("base64url");
export function verifyWatchToken(workspaceId: string, channelId: string, token: string | null | undefined): boolean {
  if (!token || !channelId) return false;
  try {
    return safeEqual(token, watchToken(workspaceId, channelId));
  } catch {
    return false;
  }
}

/** Starts a channel for the calendar (when CALENDAR_WEBHOOK_URL is set and https). Returns the old channel's ids so a renewal can stop it after the new one is saved. */
export async function startCalendarWatch(calendarId: string, deps: SyncDeps = {}, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const base = webhookUrl(env);
  if (!base || !base.startsWith("https://")) return false;
  const [cal] = await db.select().from(gc).where(eq(gc.id, calendarId));
  if (!cal || cal.deletedAt || !cal.isShown) return false;
  const owner = await loadOwner(cal.userId);
  if (!owner || owner.conn.status !== "connected") return false;
  const channelId = randomUUID();
  const r = await googleJson(owner.ctx, `/calendars/${encodeURIComponent(cal.googleId)}/events/watch`, deps, {
    method: "POST",
    json: { id: channelId, type: "web_hook", address: `${base.replace(/\/+$/, "")}/${cal.workspaceId}`, token: watchToken(cal.workspaceId, channelId), params: { ttl: "2592000" } }, // the longest Google allows is applied if lower
  });
  if (r.status !== 200 || typeof r.body.resourceId !== "string") return false;
  const expires = Number(r.body.expiration);
  await db.update(gc).set({ watchChannelId: channelId, watchResourceId: r.body.resourceId, watchExpiresAt: Number.isFinite(expires) ? new Date(expires) : new Date(nowOf(deps).getTime() + 7 * DAY), updatedAt: nowOf(deps) }).where(eq(gc.id, calendarId));
  if (cal.watchChannelId && cal.watchResourceId) await stopChannel(owner.ctx, cal.watchChannelId, cal.watchResourceId, deps);
  return true;
}

async function stopChannel(ctx: PlatformCtx, channelId: string, resourceId: string, deps: SyncDeps) {
  try {
    await googleJson(ctx, "/channels/stop", deps, { method: "POST", json: { id: channelId, resourceId } }); // 404 (already gone) is fine
  } catch (e) {
    console.error("[calendar-sync] stop watch", e instanceof Error ? e.message : e);
  }
}

export async function stopCalendarWatch(calendarId: string, deps: SyncDeps = {}): Promise<void> {
  const [cal] = await db.select().from(gc).where(eq(gc.id, calendarId));
  if (!cal?.watchChannelId) return;
  await db.update(gc).set({ watchChannelId: null, watchResourceId: null, watchExpiresAt: null, updatedAt: nowOf(deps) }).where(eq(gc.id, calendarId));
  const owner = await loadOwner(cal.userId);
  if (owner && owner.conn.status === "connected" && cal.watchResourceId) await stopChannel(owner.ctx, cal.watchChannelId, cal.watchResourceId, deps);
}

/** CA-1 logic 8: channels ending within 24 hours get a new one; a hidden or deleted calendar's channel is stopped, never renewed. Shown calendars with no channel get one. */
export async function renewCalendarWatches(deps: SyncDeps = {}, env: Record<string, string | undefined> = process.env): Promise<void> {
  const now = nowOf(deps);
  const stale = await db.select({ id: gc.id }).from(gc).where(and(isNotNull(gc.watchChannelId), or(eq(gc.isShown, false), isNotNull(gc.deletedAt))));
  for (const c of stale) await stopCalendarWatch(c.id, deps).catch(log);
  if (!webhookUrl(env)) return;
  const due = await db
    .select({ id: gc.id })
    .from(gc)
    .where(and(eq(gc.isShown, true), isNull(gc.deletedAt), or(isNull(gc.watchChannelId), lt(gc.watchExpiresAt, new Date(now.getTime() + DAY))), deps.workspaceId ? eq(gc.workspaceId, deps.workspaceId) : undefined,
      sql`exists (select 1 from workspaces w where w.id = ${gc.workspaceId} and w.deleted_at is null)`));
  for (const c of due) await startCalendarWatch(c.id, deps, env).catch(log);
}
const log = (e: unknown) => console.error("[calendar-sync]", e instanceof Error ? e.message : e);

/** CA-1 logic 6: what the notify route does. Returns the HTTP status; the body is always empty (nothing is echoed). */
export async function handleGoogleNotification(input: { workspaceId: string; channelId: string | null; resourceState: string | null; token: string | null }, run: (calendarId: string) => unknown = (id) => void queueCalendarSync(id)): Promise<200 | 401> {
  const { workspaceId, channelId, token } = input;
  if (!channelId || !verifyWatchToken(workspaceId, channelId, token)) return 401;
  setWorkspace(workspaceId); // 7.8 GP-1: the token proves the organisation
  const [cal] = await db.select({ id: gc.id, workspaceId: gc.workspaceId }).from(gc).where(eq(gc.watchChannelId, channelId));
  if (cal && cal.workspaceId !== workspaceId) return 401;
  if (!cal || input.resourceState === "sync") return 200; // unknown (renewed-away) channel or the first hello: nothing to do
  const [ws] = await db.select({ deletedAt: schema.workspaces.deletedAt }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  if (ws?.deletedAt) return 200; // D-2: an organisation being deleted reads nothing; the poll catches up if it is cancelled
  run(cal.id);
  return 200;
}

/* Poll, window roll, purge, removal ------------------------------------------------------------------------------ */

/** Calendars still being read (waiting out a backoff, say): the next tick leaves them and reads the others. */
const polling = new Set<string>();

/** CA-1 logic 7. Shown, live calendars older than the poll interval, for people seen in the last 14 days; everyone else once a day. */
export async function pollCalendars(deps: SyncDeps = {}, concurrency = 4): Promise<number> {
  const now = nowOf(deps);
  const pollAt = new Date(now.getTime() - pollMinutes() * 60_000);
  const dayAt = new Date(now.getTime() - DAY);
  const seenAt = new Date(now.getTime() - 14 * DAY);
  const healAt = new Date(now.getTime() + (WINDOW_DAYS_AHEAD - 14) * DAY); // a missed weekly roll: the window has shrunk by two weeks
  const due = await db.execute<{ id: string; user_id: string; heal: boolean }>(sql`
    select c.id, c.user_id, (c.window_end is not null and c.window_end < ${healAt.toISOString()}::timestamptz) as heal
    from google_calendars c
    join users u on u.id = c.user_id and u.active and u.removed_at is null
    join user_connections k on k.id = c.connection_id and k.status = 'connected'
    join workspaces w on w.id = c.workspace_id and w.deleted_at is null
    where c.is_shown and c.deleted_at is null${scoped(deps, "c.workspace_id")}
      and (c.last_synced_at is null
        or (c.last_synced_at < ${pollAt.toISOString()}::timestamptz and (lower(u.email) = ${autologinEmail()}::text or exists (select 1 from sessions s where lower(s.email) = lower(u.email) and s.last_seen > ${seenAt.toISOString()}::timestamptz)))
        or c.last_synced_at < ${dayAt.toISOString()}::timestamptz
        or c.window_end < ${healAt.toISOString()}::timestamptz)
    order by c.last_synced_at asc nulls first`);
  const list = [...due].filter((c) => !polling.has(c.id));
  // Claimed at once: a later tick must not queue the ones still waiting for a worker.
  for (const c of list) polling.add(c.id);
  let i = 0;
  const worker = async () => {
    for (let c = list[i++]; c; c = list[i++]) {
      try {
        await syncCalendarEvents(c.id, { full: c.heal }, deps);
      } catch (e) {
        log(e); // one person's failure never stops the rest
      } finally {
        polling.delete(c.id);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
  return list.length;
}

/** Sundays 03:00 UTC: a key like "2026-12-27" once per roll, else null. */
export function rollKey(now: Date): string | null {
  return now.getUTCDay() === 0 && now.getUTCHours() === 3 ? now.toISOString().slice(0, 10) : null;
}

/** CA-1 logic 10: full syncs on every shown calendar spread over `spreadMs` (an hour), so the 90 back / 400 ahead window keeps moving. */
export async function rollSyncWindow(deps: SyncDeps = {}, spreadMs = 3_600_000): Promise<number> {
  const cals = await db.select({ id: gc.id }).from(gc).innerJoin(uc, and(eq(uc.id, gc.connectionId), eq(uc.status, "connected"))).innerJoin(schema.workspaces, and(eq(schema.workspaces.id, gc.workspaceId), isNull(schema.workspaces.deletedAt))).where(and(eq(gc.isShown, true), isNull(gc.deletedAt), deps.workspaceId ? eq(gc.workspaceId, deps.workspaceId) : undefined));
  const gap = cals.length > 1 ? Math.floor(spreadMs / cals.length) : 0;
  for (const [n, c] of cals.entries()) {
    if (n > 0 && gap) await sleepOf(deps)(gap);
    await syncCalendarEvents(c.id, { full: true }, deps).catch(log);
  }
  return cals.length;
}

/** CA-1 logic 11: events marked deleted more than 7 days ago are removed for good. */
export async function purgeCalendarCache(deps: SyncDeps = {}): Promise<number> {
  const gone = await db.delete(ce).where(and(isNotNull(ce.deletedAt), lt(ce.deletedAt, new Date(nowOf(deps).getTime() - 7 * DAY)), deps.workspaceId ? eq(ce.workspaceId, deps.workspaceId) : undefined)).returning({ id: ce.id });
  return gone.length;
}

/** CA-1 logic 12: stops each watch and deletes the person's calendars (events cascade). calendar_prefs stay; Google is untouched. */
export async function removeCalendarDataForUser(userId: string, deps: SyncDeps = {}): Promise<void> {
  const cals = await db.select({ id: gc.id }).from(gc).where(and(eq(gc.userId, userId), isNotNull(gc.watchChannelId)));
  for (const c of cals) await stopCalendarWatch(c.id, deps).catch(log);
  await db.delete(gc).where(eq(gc.userId, userId));
}

/**
 * Removal sweep, every tick: people removed from the firm and revoked connections lose their cache; an expired or errored
 * connection keeps it (greyed on the page) and gets the one alert (also covers 7.3 marking it expired before we noticed).
 */
export async function sweepCalendarAccess(deps: SyncDeps = {}): Promise<void> {
  const now = nowOf(deps);
  const removed = await db.execute<{ user_id: string }>(sql`select distinct c.user_id from google_calendars c join users u on u.id = c.user_id where (not u.active or u.removed_at is not null)${scoped(deps, "c.workspace_id")}`);
  for (const r of removed) await removeCalendarDataForUser(r.user_id, deps).catch(log);
  const revoked = await db.execute<{ user_id: string }>(sql`select distinct c.user_id from google_calendars c join user_connections k on k.id = c.connection_id where k.status = 'revoked'${scoped(deps, "c.workspace_id")}`);
  for (const r of revoked) await removeCalendarDataForUser(r.user_id, deps).catch(log);
  const broken = await db.execute<{ user_id: string }>(sql`select distinct c.user_id from google_calendars c join user_connections k on k.id = c.connection_id where k.status in ('expired','error') and c.deleted_at is null${scoped(deps, "c.workspace_id")}`);
  for (const r of broken) await handleReconnect(r.user_id, now).catch(log);
}

/** People with a connected Google account and no calendar rows yet (just connected): list their calendars, then read the primary. */
export async function syncNewConnections(deps: SyncDeps = {}): Promise<void> {
  const fresh = await db.execute<{ user_id: string }>(sql`
    select k.user_id from user_connections k join users u on u.id = k.user_id and u.active and u.removed_at is null
    join workspaces w on w.id = k.workspace_id and w.deleted_at is null
    where k.provider = 'google' and k.status = 'connected' and not exists (select 1 from google_calendars c where c.user_id = k.user_id)${scoped(deps, "k.workspace_id")}`);
  for (const r of fresh) {
    try {
      const { needFirstSync } = await syncCalendarList(r.user_id, deps);
      for (const id of needFirstSync) await syncCalendarEvents(id, { full: true }, deps);
    } catch (e) {
      if (e instanceof GoogleReconnect) await handleReconnect(r.user_id, nowOf(deps)).catch(log);
      else log(e);
    }
  }
}

/** Daily: refresh every connected person's calendar list (new and removed Google calendars). */
export async function syncAllCalendarLists(deps: SyncDeps = {}): Promise<void> {
  const people = await db.execute<{ user_id: string }>(sql`select k.user_id from user_connections k join users u on u.id = k.user_id and u.active and u.removed_at is null join workspaces w on w.id = k.workspace_id and w.deleted_at is null where k.provider = 'google' and k.status = 'connected'${scoped(deps, "k.workspace_id")}`);
  for (const r of people) await syncCalendarList(r.user_id, deps).catch((e) => (e instanceof GoogleReconnect ? handleReconnect(r.user_id, nowOf(deps)) : log(e)));
}

/** One pass of the worker loop (server/calendar-sync.ts). Each step is guarded: a failing step never blocks the next. */
export async function calendarSyncTick(deps: SyncDeps = {}): Promise<void> {
  for (const step of [() => sweepCalendarAccess(deps), () => syncNewConnections(deps), () => pollCalendars(deps)]) await step().catch(log);
}
