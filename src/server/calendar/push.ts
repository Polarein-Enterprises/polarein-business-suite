/*
 * 7.4 Calendar, outbound (PBS-7.4.5, 7.4.6, 7.4.7): table dates pushed one way to a shared Google calendar.
 * The collab process (server/calendar-push.ts) and the Next app both load this, so: no "server-only", no next/headers.
 *
 * Flow: a changed row (or a backfill) makes a `calendar_push_items` row "pending"; drainPushQueue claims due items with a
 * short lease (UPDATE ... RETURNING, SKIP LOCKED) and pushRowToGoogle writes the event. The event id is a hash of source and
 * row, so a retry after a crash or timeout can never double-insert (a 409 becomes a patch). Failures back off 30 s, 2 min,
 * 10 min, then every 30 min, six tries, then "error". Nothing is ever written to a personal calendar; bodies carry no guests.
 */
import { refusalDigest } from "../../lib/refusal";
import { audienceOf, hiddenForAudience } from "../hidden-props";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { applyView, type ViewCtx } from "../../lib/views/apply";
import { readViewSpec } from "../../lib/views/spec";
import type { Prop, Row } from "../../lib/props/types";
import { zonedToUtc } from "../../lib/reminders";
import { buildCalendarEventPayload, eventMatches, pushEventId, type PushColour, type PushTitleMode } from "../../lib/calendar/push-payload";
import { resolveAppOrigin } from "../../lib/app-url";
import { db, schema } from "../db";
import { workspaceMeta } from "../meetings/core";
import type { PlatformCtx } from "../meetings/platforms";
import { calendarFetch, GoogleReconnect, GoogleUnavailable, type CalendarFetchDeps } from "./google";
import { translator } from "../../i18n/translator";
import { localesFor, perLanguage } from "../recipient-words";

const { calendarSources, calendarPushItems, calendarPushCalendars, pages, databaseProps, databaseViews, userConnections, users, notifications } = schema;

export type PushSource = typeof calendarSources.$inferSelect;
export type PushCalendar = typeof calendarPushCalendars.$inferSelect;
export type PushItem = typeof calendarPushItems.$inferSelect;

/** Test seams: the Google fetch, the clock, the pause between calls and the app origin. */
export type PushDeps = { google?: CalendarFetchDeps; now?: () => Date; pace?: (ms: number) => Promise<void>; origin?: string | null;
  /** Tests: only this workspace's items are claimed, picked up and checked, so parallel test files can't take each other's queue. Unset in production. */
  workspaceId?: string };

export const BACKOFF_SECONDS = [30, 120, 600, 1800, 1800, 1800] as const;
export const MAX_ATTEMPTS = BACKOFF_SECONDS.length;
export const LEASE_SECONDS = 120;
/** Google allows far more; four calls a second keeps a 2,000-row backfill comfortably inside its limits. */
export const CALLS_PER_SECOND = 4;
export const ERRORS_BEFORE_SOURCE_ERROR = 20;

const nowOf = (d?: PushDeps) => (d?.now ?? (() => new Date()))();
const day = (d: Date) => d.toISOString().slice(0, 10);

/** The Google client for a push calendar: its owner's connection. Null when the owner or their connection is gone. */
export async function ownerCtx(cal: Pick<PushCalendar, "ownerConnectionId" | "workspaceId">): Promise<PlatformCtx | null> {
  if (!cal.ownerConnectionId) return null;
  const [r] = await db
    .select({ userId: userConnections.userId, email: users.email, status: userConnections.status, active: users.active })
    .from(userConnections)
    .innerJoin(users, eq(users.id, userConnections.userId))
    .where(and(eq(userConnections.id, cal.ownerConnectionId), eq(userConnections.workspaceId, cal.workspaceId), eq(userConnections.provider, "google")));
  return r && r.active && r.status === "connected" ? { workspaceId: cal.workspaceId, userId: r.userId, email: r.email } : null;
}

/** calendarFetch with the retries replaced by the item backoff: the first 429/5xx/network error ends the call (Transient). */
export class Transient extends Error {}
const failFast = (d?: PushDeps): CalendarFetchDeps => ({ ...d?.google, sleep: async () => { throw new Transient("Google is busy or not answering."); } });

type Outcome = { kind: "ok"; json?: Record<string, unknown> } | { kind: "gone" } | { kind: "conflict" } | { kind: "transient"; message: string } | { kind: "forbidden"; message: string } | { kind: "other"; message: string };

async function google(ctx: PlatformCtx, path: string, init: Parameters<typeof calendarFetch>[2], d?: PushDeps): Promise<Outcome> {
  let res: Response;
  try {
    res = await calendarFetch(ctx, path, init, failFast(d));
  } catch (e) {
    if (e instanceof Transient || e instanceof GoogleUnavailable) return { kind: "transient", message: "Google Calendar is busy. Trying again shortly." };
    throw e; // GoogleReconnect and anything unexpected go to the caller
  }
  if (res.ok) return { kind: "ok", json: res.status === 204 ? undefined : ((await res.json().catch(() => undefined)) as Record<string, unknown> | undefined) };
  if (res.status === 404 || res.status === 410) return { kind: "gone" };
  if (res.status === 409) return { kind: "conflict" };
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null;
  const reason = body?.error?.errors?.[0]?.reason ?? "";
  const message = body?.error?.message ?? `Google answered ${res.status}.`;
  if (res.status === 429 || (res.status === 403 && /ratelimit|quota/i.test(reason))) return { kind: "transient", message: "Google is limiting requests. Trying again shortly." };
  if (res.status === 403) return { kind: "forbidden", message };
  return { kind: "other", message };
}

/* ---------- reading the source's rows (as the system, not as a person) ---------- */

type SourceData = { tableName: string; props: Prop[]; rows: Row[]; broken?: string };

/** Rows of a source's table (or saved view) with their date cells. `rowId` limits it to one row. The view filter runs as the source's creator. */
export async function readSource(s: PushSource, rowId?: string): Promise<SourceData> {
  const [table] = await db.select({ title: pages.title, deletedAt: pages.deletedAt }).from(pages).where(and(eq(pages.id, s.tableId), eq(pages.workspaceId, s.workspaceId)));
  if (!table || table.deletedAt) return { tableName: s.name, props: [], rows: [], broken: "The table is gone or in Trash." };
  const props = (await db.select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, options: databaseProps.options, config: databaseProps.config, description: databaseProps.description }).from(databaseProps).where(eq(databaseProps.databasePageId, s.tableId))) as Prop[];
  if (!props.some((p) => p.id === s.dateFieldId)) return { tableName: table.title, props, rows: [], broken: "The date field was deleted." };
  // 7.6 AC-25: events go to the creator's own Google Calendar, so a date column hidden from their role is not pushed.
  const [creator] = await db.select({ role: users.role }).from(users).where(eq(users.id, s.createdBy));
  const hidden = await hiddenForAudience(audienceOf(creator?.role), s.workspaceId, s.tableId);
  if (hidden.has(s.dateFieldId) || (s.endDateFieldId && hidden.has(s.endDateFieldId))) return { tableName: table.title, props, rows: [], broken: "The date field is hidden from you." };
  const stored = await db
    .select({ id: pages.id, title: pages.title, props: pages.props, computed: pages.computed, createdAt: pages.createdAt, createdBy: pages.createdBy })
    .from(pages)
    .where(and(eq(pages.parentId, s.tableId), isNull(pages.deletedAt), rowId ? eq(pages.id, rowId) : undefined));
  let rows = stored.map((r) => ({ id: r.id, title: r.title, props: r.props ?? {}, computed: r.computed ?? {}, meta: { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: null, editedBy: null, number: null } })) as unknown as Row[];
  if (s.viewId) {
    const [v] = await db.select({ spec: databaseViews.spec }).from(databaseViews).where(and(eq(databaseViews.id, s.viewId), eq(databaseViews.databasePageId, s.tableId)));
    if (!v) return { tableName: table.title, props, rows: [], broken: "The saved view was deleted." };
    const meta = await workspaceMeta(s.workspaceId);
    const spec = { ...readViewSpec(v.spec, props), group: null, subGroup: null, sorts: [], search: "" };
    const ctx: ViewCtx = { me: s.createdBy, timeZone: meta.timeZone, weekStart: "monday", now: new Date(), databaseId: s.tableId };
    const keep = new Set(applyView(rows, props, spec, ctx).groups.flatMap((g) => [...g.rows, ...(g.sub?.flatMap((x) => x.rows) ?? [])]).map((r) => r.id));
    rows = rows.filter((r) => keep.has(r.id));
  }
  return { tableName: table.title, props, rows };
}

/** A row's date cell (or stored formula result) and the end cell's value. */
export const rowDates = (s: Pick<PushSource, "dateFieldId" | "endDateFieldId">, props: Prop[], row: Row) => {
  const cell = (id: string | null) => {
    if (!id) return undefined;
    const p = props.find((x) => x.id === id);
    return p?.type === "formula" || p?.type === "rollup" ? row.computed?.[id] : row.props?.[id];
  };
  return { value: cell(s.dateFieldId), endValue: cell(s.endDateFieldId) };
};

export async function payloadFor(s: PushSource, cal: Pick<PushCalendar, "timeZone">, data: SourceData, row: Row, d?: PushDeps) {
  const origin = d?.origin !== undefined ? d.origin : resolveAppOrigin(null);
  return buildCalendarEventPayload({ sourceId: s.id, rowId: row.id, rowTitle: row.title, tableName: data.tableName, mode: s.pushTitleMode as PushTitleMode, colour: s.colour as PushColour, ...rowDates(s, data.props, row), timeZone: cal.timeZone, origin });
}

/* ---------- alerts: once per day ---------- */

export const adminIdsOf = async (workspaceId: string) => (await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true), inArray(users.role, ["owner", "admin"])))).map((r) => r.id);

/** Inbox alert (kind sent_to_you, on the table page). The key plus the date is the primary key, so each person gets it once per day. */
/** A sentence in the receiver's words (the "server.calendar" messages). */
type Say = (t: (key: string, values?: Record<string, string>) => string) => string;

export async function alertOnce(opts: { workspaceId: string; pageId: string; userIds: string[]; key: string; subject: Say; message: Say | string }, d?: PushDeps) {
  const ids = [...new Set(opts.userIds)];
  if (!ids.length) return;
  const locale = await localesFor(db, ids);
  const words = perLanguage((language) => {
    const t = translator(language, "server.calendar");
    return t;
  });
  const detail = (userId: string) => {
    const t = words(locale(userId).language);
    return { subject: opts.subject(t), message: typeof opts.message === "function" ? opts.message(t) : opts.message };
  };
  await db.insert(notifications).values(ids.map((userId) => ({ workspaceId: opts.workspaceId, userId, actorId: null, pageId: opts.pageId, kind: "sent_to_you" as const, sourceId: `calendar-push:${opts.key}:${day(nowOf(d))}`, detail: detail(userId) }))).onConflictDoNothing();
}

async function alertSource(s: PushSource, subject: Say, message: Say | string, key: string, d?: PushDeps) {
  await alertOnce({ workspaceId: s.workspaceId, pageId: s.tableId, userIds: [s.createdBy, ...(await adminIdsOf(s.workspaceId))], key: `${key}:${s.id}`, subject, message }, d);
}

/** Calendar-level trouble (owner lost, deleted in Google, no access): the calendar's status, its sources paused or in error, one alert per source. */
export async function setCalendarTrouble(cal: PushCalendar, status: "owner_lost" | "missing_in_google" | "error", reason: string, d?: PushDeps) {
  await db.update(calendarPushCalendars).set({ status, statusReason: reason, updatedAt: nowOf(d) }).where(eq(calendarPushCalendars.id, cal.id));
  const sources = await db.update(calendarSources).set({ pushStatus: status === "error" ? "error" : "paused", pushStatusReason: reason, updatedAt: nowOf(d) }).where(and(eq(calendarSources.pushCalendarId, cal.id), eq(calendarSources.pushEnabled, true), isNull(calendarSources.deletedAt))).returning();
  for (const s of sources) await alertSource(s, (t) => t("stopped", { calendar: cal.name }), reason, "cal", d);
}

/* ---------- one row ---------- */

export type PushResult = "nothing" | "skipped" | "inserted" | "patched" | "removed" | "stopped" | "retry" | "error";

async function recordFailure(item: PushItem, s: PushSource, message: string, transient: boolean, d?: PushDeps): Promise<PushResult> {
  const attempts = item.attempts + 1;
  const giveUp = !transient || attempts >= MAX_ATTEMPTS;
  await db.update(calendarPushItems).set({ attempts, lastError: message.slice(0, 500), status: giveUp ? "error" : "pending", nextAttemptAt: giveUp ? null : new Date(nowOf(d).getTime() + BACKOFF_SECONDS[attempts - 1] * 1000), updatedAt: nowOf(d) }).where(eq(calendarPushItems.id, item.id));
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(calendarPushItems).where(and(eq(calendarPushItems.sourceId, s.id), eq(calendarPushItems.status, "error")));
  if (n > ERRORS_BEFORE_SOURCE_ERROR && s.pushStatus !== "error") {
    await db.update(calendarSources).set({ pushStatus: "error", pushStatusReason: "More than 20 rows could not be pushed.", updatedAt: nowOf(d) }).where(eq(calendarSources.id, s.id));
    await alertSource(s, (t) => t("errors", { source: s.name }), (t) => t("errorsHint"), "errors", d);
  }
  return giveUp ? "error" : "retry";
}

async function recordSuccess(item: PushItem, s: PushSource, status: "synced" | "removed", hash: string | null, d?: PushDeps) {
  const t = nowOf(d);
  await db.update(calendarPushItems).set({ status, payloadHash: hash, attempts: 0, nextAttemptAt: null, lastError: null, ...(status === "synced" ? { lastPushedAt: t } : {}), updatedAt: t }).where(eq(calendarPushItems.id, item.id));
  if (s.pushStatus === "error" && s.pushEnabled) await db.update(calendarSources).set({ pushStatus: "active", pushStatusReason: null, updatedAt: t }).where(eq(calendarSources.id, s.id));
}

/**
 * Brings one row's Google event in line with the table (PRD logic 7 and 8). Wanted = source on, row live, has a date, passes the view.
 * Source off or deleted: the event is removed. Source broken or paused: nothing is touched.
 */
export async function pushRowToGoogle(sourceId: string, rowId: string, d?: PushDeps): Promise<PushResult> {
  const [s] = await db.select().from(calendarSources).where(eq(calendarSources.id, sourceId));
  if (!s) return "stopped";
  // A table in Trash or deleted for good takes its events with it (PRD logic 14): other people read this calendar.
  const removing = !s.pushEnabled || !!s.deletedAt || !(await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, s.tableId), isNull(pages.deletedAt)))).length;
  if (!removing && (s.status === "broken" || s.pushStatus === "paused")) return "stopped";
  let [item] = await db.select().from(calendarPushItems).where(and(eq(calendarPushItems.sourceId, s.id), eq(calendarPushItems.rowId, rowId)));
  const calId = item?.pushCalendarId ?? s.pushCalendarId;
  if (!calId) return "stopped";
  const [cal] = await db.select().from(calendarPushCalendars).where(eq(calendarPushCalendars.id, calId));
  if (!cal || cal.deletedAt) return "stopped";

  let wanted: Awaited<ReturnType<typeof payloadFor>> = null;
  if (!removing) {
    const data = await readSource(s, rowId);
    if (data.broken) {
      await db.update(calendarSources).set({ status: "broken", statusReason: data.broken, updatedAt: nowOf(d) }).where(eq(calendarSources.id, s.id));
      return "stopped";
    }
    if (data.rows[0]) wanted = await payloadFor(s, cal, data, data.rows[0], d);
  }
  if (!item) {
    if (!wanted) return "nothing";
    [item] = await db.insert(calendarPushItems).values({ sourceId: s.id, rowId, pushCalendarId: cal.id, googleEventId: pushEventId(s.id, rowId) }).onConflictDoUpdate({ target: [calendarPushItems.sourceId, calendarPushItems.rowId], set: { updatedAt: nowOf(d) } }).returning();
  }
  if (item.status === "removed" && !wanted) return "nothing";
  if (wanted && item.payloadHash === wanted.hash) { // the hash is only stored after Google confirmed it
    await recordSuccess(item, s, "synced", wanted.hash, d);
    return "skipped";
  }
  const ctx = await ownerCtx(cal);
  if (!ctx) {
    await setCalendarTrouble(cal, "owner_lost", "The person who made this calendar has left or disconnected Google. An Admin can take it over.", d);
    return "stopped";
  }
  const events = `/calendars/${encodeURIComponent(cal.googleId)}/events`;
  const one = `${events}/${item.googleEventId}`;
  try {
    if (!wanted) {
      const r = await google(ctx, one, { method: "DELETE" }, d);
      if (r.kind === "ok" || r.kind === "gone") {
        await recordSuccess(item, s, "removed", null, d);
        return "removed";
      }
      return failed(r, item, s, cal, d);
    }
    const existed = !!item.lastPushedAt && item.status !== "removed";
    const insert = () => google(ctx, events, { method: "POST", json: { id: item.googleEventId, ...wanted!.body } }, d);
    const patch = () => google(ctx, one, { method: "PATCH", json: { ...wanted!.body, description: wanted!.body.description ?? null, status: "confirmed" } }, d);
    let r = existed ? await patch() : await insert();
    let kind: PushResult = existed ? "patched" : "inserted";
    if (existed && r.kind === "gone") (r = await insert()), (kind = "inserted");
    if (r.kind === "conflict") (r = await patch()), (kind = "patched"); // our id already exists: a retry, or a cancelled event coming back
    if (r.kind === "ok") {
      await recordSuccess(item, s, "synced", wanted.hash, d);
      return kind;
    }
    // A 404 on insert means the calendar itself is gone; on a patch it means the event is.
    return failed(r, item, s, cal, d, kind === "inserted");
  } catch (e) {
    if (e instanceof GoogleReconnect) {
      await setCalendarTrouble(cal, "owner_lost", "Google no longer accepts the calendar owner's connection. An Admin can take it over.", d);
      return "stopped";
    }
    throw e;
  }
}

async function failed(r: Outcome, item: PushItem, s: PushSource, cal: PushCalendar, d: PushDeps | undefined, writing = false): Promise<PushResult> {
  if (r.kind === "gone" && writing) {
    await setCalendarTrouble(cal, "missing_in_google", `"${cal.name}" was deleted in Google Calendar. Remove it here and make a new shared calendar.`, d);
    return recordFailure(item, s, "The shared calendar no longer exists in Google.", true, d);
  }
  if (r.kind === "forbidden") {
    await setCalendarTrouble(cal, "error", `Google refused access to "${cal.name}": ${r.message}`, d);
    return recordFailure(item, s, r.message, false, d);
  }
  if (r.kind === "transient") return recordFailure(item, s, r.message, true, d);
  return recordFailure(item, s, r.kind === "other" ? r.message : "Google could not save this event.", false, d);
}

/* ---------- the queue ---------- */

/** Claims due pending items with a lease so a second process or a crash can't double-handle them, then pushes each, at most four a second. */
export async function drainPushQueue(opts: { fresh?: boolean; pushCalendarId?: string; limit?: number } = {}, d?: PushDeps): Promise<{ handled: number; results: Record<string, number> }> {
  const now = nowOf(d);
  const lease = new Date(now.getTime() + LEASE_SECONDS * 1000);
  const claimed = await db.execute<{ source_id: string; row_id: string }>(sql`
    update calendar_push_items set next_attempt_at = ${lease.toISOString()}::timestamptz
    where id in (
      select id from calendar_push_items
      where status = 'pending' and (next_attempt_at is null or next_attempt_at <= ${now.toISOString()}::timestamptz)
        ${opts.fresh ? sql`and attempts = 0` : sql``}
        ${opts.pushCalendarId ? sql`and push_calendar_id = ${opts.pushCalendarId}` : sql``}
        ${d?.workspaceId ? sql`and source_id in (select id from calendar_sources where workspace_id = ${d.workspaceId})` : sql``}
        and source_id in (select s.id from calendar_sources s where ${standing})
      order by updated_at limit ${opts.limit ?? 200} for update skip locked)
    returning source_id, row_id`);
  const results: Record<string, number> = {};
  const pace = d?.pace ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (const c of claimed) {
    let r: PushResult;
    try {
      r = await pushRowToGoogle(c.source_id, c.row_id, d);
    } catch (e) {
      console.error("[calendar-push]", e instanceof Error ? e.message : e);
      r = "retry";
    }
    results[r] = (results[r] ?? 0) + 1;
    if (r === "stopped" || r === "nothing") await settleIdle(c.source_id, c.row_id, r, d);
    await pace(Math.floor(1000 / CALLS_PER_SECOND));
  }
  return { handled: claimed.length, results };
}

/** An item the push left alone must not stay leased: nothing wanted means removed; a paused source keeps it pending for later. */
async function settleIdle(sourceId: string, rowId: string, r: PushResult, d?: PushDeps) {
  const where = and(eq(calendarPushItems.sourceId, sourceId), eq(calendarPushItems.rowId, rowId), eq(calendarPushItems.status, "pending"));
  if (r === "nothing") await db.update(calendarPushItems).set({ status: "removed", nextAttemptAt: null, updatedAt: nowOf(d) }).where(where);
  else await db.update(calendarPushItems).set({ nextAttemptAt: new Date(nowOf(d).getTime() + 5 * 60_000), updatedAt: nowOf(d) }).where(where);
}

/** Every 5 minutes: the same as the per-minute drain but also the items waiting out a backoff or a lease that ran out (a killed worker). */
export const sweepPushQueue = (d?: PushDeps) => drainPushQueue({ limit: 500 }, d);

export const PICKUP_DELAY_MS = 20_000;
const OVERLAP_MS = 10_000;

const TRASHED = "The table is in Trash";

/**
 * What a change of single rows doesn't show: a pushed table that went to Trash or is gone (its events are removed), one that
 * came back (they are pushed again), and rows deleted for good, which no longer have a page to have changed.
 */
/** For a query over calendar_sources s: its organisation isn't being deleted. */
const standing = sql`not exists (select 1 from workspaces w where w.id = s.workspace_id and w.deleted_at is not null)`;

async function followTables(d?: PushDeps) {
  // An organisation being deleted is left alone (D-2).
  const mine = d?.workspaceId ? sql`and s.workspace_id = ${d.workspaceId} and ${standing}` : sql`and ${standing}`;
  const gone = sql`not exists (select 1 from pages t where t.id = s.table_id and t.deleted_at is null)`;
  await db.execute(sql`
    update calendar_push_items i set status = 'pending', attempts = 0, next_attempt_at = null, last_error = null, updated_at = now()
    from calendar_sources s
    where i.source_id = s.id and i.status = 'synced' and s.push_enabled and s.deleted_at is null ${mine}
      and (${gone} or not exists (select 1 from pages p where p.id = i.row_id))`);
  await db.execute(sql`update calendar_sources s set push_status = 'paused', push_status_reason = ${TRASHED}, updated_at = now() where s.push_enabled and s.deleted_at is null and s.push_status in ('active', 'backfilling') and ${gone} ${mine}`);
  const back = await db.execute<{ id: string }>(sql`
    update calendar_sources s set push_status = 'backfilling', push_status_reason = null,
      status = case when s.status_reason like 'The table %' then 'ok' else s.status end,
      status_reason = case when s.status_reason like 'The table %' then null else s.status_reason end, updated_at = now()
    where s.push_enabled and s.deleted_at is null and s.push_status = 'paused' and s.push_status_reason like 'The table %' and not (${gone}) ${mine}
    returning s.id`);
  // Also the ones a repair left backfilling (rows.ts syncStatus).
  const waiting = await db.execute<{ id: string }>(sql`select s.id from calendar_sources s where s.push_enabled and s.deleted_at is null and s.push_status = 'backfilling' ${mine}`);
  for (const id of new Set([...back, ...waiting].map((r) => r.id))) await runPushBackfill(id, d);
}

/**
 * Rows of pushed tables that changed (edited, trashed or restored) in (since, now - 20 s] become pending items. The delay is the
 * PRD's debounce: typing a title makes one push. Returns the `since` for the next call.
 */
export async function pickUpChanges(since: Date, d?: PushDeps): Promise<{ queued: number; next: Date }> {
  await followTables(d);
  const upper = new Date(nowOf(d).getTime() - PICKUP_DELAY_MS);
  const rows = await db.execute<{ source_id: string; row_id: string; push_calendar_id: string }>(sql`
    insert into calendar_push_items (source_id, row_id, push_calendar_id, google_event_id)
    select s.id, p.id, s.push_calendar_id, encode(sha256((s.id::text || ':' || p.id::text)::bytea), 'hex')
    from calendar_sources s
    join pages p on p.parent_id = s.table_id
    where ${d?.workspaceId ? sql`s.workspace_id = ${d.workspaceId} and` : sql``} s.push_enabled and s.deleted_at is null and s.push_calendar_id is not null and s.push_status in ('active', 'backfilling') and ${standing}
      and greatest(p.updated_at, coalesce(p.deleted_at, 'epoch'::timestamptz)) > ${since.toISOString()}::timestamptz
      and greatest(p.updated_at, coalesce(p.deleted_at, 'epoch'::timestamptz)) <= ${upper.toISOString()}::timestamptz
      and (p.props ? s.date_field_id::text or p.computed ? s.date_field_id::text
           or exists (select 1 from calendar_push_items i where i.source_id = s.id and i.row_id = p.id))
    on conflict (source_id, row_id) do update
      set status = 'pending', attempts = 0, next_attempt_at = null, last_error = null, updated_at = now()
      where calendar_push_items.status <> 'pending' or calendar_push_items.attempts > 0
    returning source_id, row_id, push_calendar_id`);
  return { queued: rows.length, next: new Date(upper.getTime() - OVERLAP_MS) };
}

/** Queues every row of a source that should have an event (and removes events of rows that no longer should). The first push of a source. */
export async function runPushBackfill(sourceId: string, d?: PushDeps): Promise<{ queued: number }> {
  const [s] = await db.select().from(calendarSources).where(eq(calendarSources.id, sourceId));
  if (!s || !s.pushEnabled || !s.pushCalendarId) return { queued: 0 };
  const [cal] = await db.select().from(calendarPushCalendars).where(eq(calendarPushCalendars.id, s.pushCalendarId));
  if (!cal) return { queued: 0 };
  const data = await readSource(s);
  if (data.broken) {
    await db.update(calendarSources).set({ status: "broken", statusReason: data.broken, pushStatus: "paused", pushStatusReason: data.broken, updatedAt: nowOf(d) }).where(eq(calendarSources.id, s.id));
    return { queued: 0 };
  }
  const wantedIds = new Set<string>();
  for (const r of data.rows) if (await payloadFor(s, cal, data, r, d)) wantedIds.add(r.id);
  const values = [...wantedIds].map((rowId) => ({ sourceId: s.id, rowId, pushCalendarId: cal.id, googleEventId: pushEventId(s.id, rowId) }));
  for (let i = 0; i < values.length; i += 500)
    await db.insert(calendarPushItems).values(values.slice(i, i + 500)).onConflictDoUpdate({ target: [calendarPushItems.sourceId, calendarPushItems.rowId], set: { status: "pending", attempts: 0, nextAttemptAt: null, updatedAt: nowOf(d) }, setWhere: sql`${calendarPushItems.status} in ('removed', 'error')` });
  // Rows with an item but no longer wanted: pending, so the push removes their event.
  const stale = await db.select({ rowId: calendarPushItems.rowId }).from(calendarPushItems).where(and(eq(calendarPushItems.sourceId, s.id), inArray(calendarPushItems.status, ["synced", "pending", "error"])));
  const drop = stale.map((x) => x.rowId).filter((id) => !wantedIds.has(id));
  if (drop.length) await db.update(calendarPushItems).set({ status: "pending", attempts: 0, nextAttemptAt: null, updatedAt: nowOf(d) }).where(and(eq(calendarPushItems.sourceId, s.id), inArray(calendarPushItems.rowId, drop)));
  await db.update(calendarSources).set({ pushStatus: "active", pushStatusReason: null, pushLastRunAt: nowOf(d), updatedAt: nowOf(d) }).where(and(eq(calendarSources.id, s.id), eq(calendarSources.pushStatus, "backfilling")));
  return { queued: values.length + drop.length };
}

/** Stop pushing or delete the source: every live item goes back in the queue and its event is removed. Call before deleting a source (the items cascade with it). */
export async function queueSourceRemoval(sourceId: string, d?: PushDeps): Promise<number> {
  const r = await db.update(calendarPushItems).set({ status: "pending", attempts: 0, nextAttemptAt: null, updatedAt: nowOf(d) }).where(and(eq(calendarPushItems.sourceId, sourceId), inArray(calendarPushItems.status, ["synced", "pending", "error"]))).returning({ id: calendarPushItems.id });
  return r.length;
}

/* ---------- nightly check ---------- */

export type ReconcileResult = { checked: number; fixed: number; missing: number; removed: number };

/**
 * Lists the Google calendar's events that carry polareinRowId and compares with the items (PRD logic 11): orphans are deleted,
 * events someone deleted in Google come back, events that differ from the table are patched back. Events without our property
 * (someone's own) are never touched. Fixes are pushed before this returns, so "Check now" shows a real result.
 */
export async function reconcilePushCalendar(pushCalendarId: string, d?: PushDeps): Promise<ReconcileResult> {
  const [cal] = await db.select().from(calendarPushCalendars).where(eq(calendarPushCalendars.id, pushCalendarId));
  if (!cal || cal.deletedAt) throw new Error("Calendar not found");
  const ctx = await ownerCtx(cal);
  if (!ctx) {
    await setCalendarTrouble(cal, "owner_lost", "The person who made this calendar has left or disconnected Google. An Admin can take it over.", d);
    return { checked: 0, fixed: 0, missing: 0, removed: 0 };
  }
  const found = new Map<string, Record<string, unknown>>();
  let token: string | undefined;
  try {
    do {
      const r = await google(ctx, `/calendars/${encodeURIComponent(cal.googleId)}/events?maxResults=250&showDeleted=false&singleEvents=false${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`, {}, d);
      if (r.kind === "gone") {
        await setCalendarTrouble(cal, "missing_in_google", `"${cal.name}" was deleted in Google Calendar. Remove it here and make a new shared calendar.`, d);
        return { checked: 0, fixed: 0, missing: 0, removed: 0 };
      }
      if (r.kind === "forbidden") {
        await setCalendarTrouble(cal, "error", `Google refused access to "${cal.name}": ${r.message}`, d);
        return { checked: 0, fixed: 0, missing: 0, removed: 0 };
      }
      if (r.kind !== "ok") throw new Transient("Google could not list the calendar.");
      for (const e of (r.json?.items as Record<string, unknown>[] | undefined) ?? []) {
        const rowId = (e.extendedProperties as { private?: Record<string, string> } | undefined)?.private?.polareinRowId;
        if (rowId && typeof e.id === "string") found.set(e.id, e);
      }
      token = r.json?.nextPageToken as string | undefined;
    } while (token);
  } catch (e) {
    if (e instanceof GoogleReconnect) {
      await setCalendarTrouble(cal, "owner_lost", "Google no longer accepts the calendar owner's connection. An Admin can take it over.", d);
      return { checked: 0, fixed: 0, missing: 0, removed: 0 };
    }
    throw e;
  }
  const items = await db.select().from(calendarPushItems).where(eq(calendarPushItems.pushCalendarId, cal.id));
  const byEvent = new Map(items.map((i) => [i.googleEventId, i]));
  const out: ReconcileResult = { checked: found.size, fixed: 0, missing: 0, removed: 0 };

  for (const [eventId] of found) {
    const item = byEvent.get(eventId);
    if (item && item.status !== "removed") continue;
    const r = await google(ctx, `/calendars/${encodeURIComponent(cal.googleId)}/events/${eventId}`, { method: "DELETE" }, d);
    if (r.kind === "ok" || r.kind === "gone") out.removed++;
  }
  const sources = new Map((await db.select().from(calendarSources).where(inArray(calendarSources.id, [...new Set(items.map((i) => i.sourceId))]))).map((s) => [s.id, s]));
  const redo: string[] = [];
  for (const item of items) {
    if (item.status !== "synced") continue;
    const s = sources.get(item.sourceId);
    if (!s || !s.pushEnabled) continue;
    const g = found.get(item.googleEventId);
    if (!g) {
      out.missing++;
      redo.push(item.id);
      continue;
    }
    const data = await readSource(s, item.rowId);
    const want = data.rows[0] ? await payloadFor(s, cal, data, data.rows[0], d) : null;
    // No event wanted any more (the row was deleted for good, or lost its date while nothing was listening): the push removes it.
    if (want ? !eventMatches(g, want.body, zonedToUtc) : !data.broken) {
      out.fixed++;
      redo.push(item.id);
    }
  }
  if (redo.length) {
    // Missing events are re-inserted (no lastPushedAt); changed ones are patched (payload hash cleared so the skip rule doesn't apply).
    await db.update(calendarPushItems).set({ status: "pending", attempts: 0, nextAttemptAt: null, payloadHash: null, updatedAt: nowOf(d) }).where(inArray(calendarPushItems.id, redo));
    const gone = items.filter((i) => redo.includes(i.id) && !found.has(i.googleEventId)).map((i) => i.id);
    if (gone.length) await db.update(calendarPushItems).set({ lastPushedAt: null }).where(inArray(calendarPushItems.id, gone));
    await drainPushQueue({ pushCalendarId: cal.id, limit: 1000 }, d);
  }
  await db.update(calendarPushCalendars).set({ lastReconciledAt: nowOf(d), ...(cal.status === "error" ? { status: "active" as const, statusReason: null } : {}), updatedAt: nowOf(d) }).where(eq(calendarPushCalendars.id, cal.id));
  return out;
}

/* ---------- the source's push settings, preview and status (callers have already checked Full access on the table) ---------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;
/** "All day · 23 Dec", "All day · 5 – 7 Dec", "14:30 · 5 Dec". */
export function whenLabel(body: { start: { date?: string; dateTime?: string }; end: { date?: string; dateTime?: string } }): string {
  if (body.start.date) {
    const last = new Date(Date.parse(`${body.end.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    return last > body.start.date ? `All day · ${short(body.start.date)} – ${short(last)}` : `All day · ${short(body.start.date)}`;
  }
  return `${body.start.dateTime!.slice(11, 16)} · ${short(body.start.dateTime!)}`;
}

export type PushPreview = { count: number; samples: { title: string; when: string }[]; warnings: string[]; colour: string };
export const PRIVATE_WARNING = "People who cannot open this table will see these titles in Google Calendar. Choose “Show as Busy only” to hide them.";
export const BIG_WARNING = "This table has more than 2,000 dates. The first push takes about 30 minutes.";

/** Count, five sample titles as they will look in Google, and the PRD's two warnings. */
export async function getPushPreview(s: PushSource, draft: { pushCalendarId: string; titleMode: PushTitleMode }, d?: PushDeps): Promise<PushPreview> {
  const [cal] = await db.select().from(calendarPushCalendars).where(and(eq(calendarPushCalendars.id, draft.pushCalendarId), eq(calendarPushCalendars.workspaceId, s.workspaceId), isNull(calendarPushCalendars.deletedAt)));
  if (!cal) throw new Error("That shared calendar doesn't exist.");
  const data = await readSource(s);
  const as = { ...s, pushTitleMode: draft.titleMode };
  const built: { title: string; when: string }[] = [];
  let count = 0;
  for (const r of data.rows) {
    const p = await payloadFor(as, cal, data, r, d);
    if (!p) continue;
    count++;
    if (built.length < 5) built.push({ title: p.body.summary, when: whenLabel(p.body) });
  }
  const [vis] = await db.execute<{ visibility: string | null }>(sql`select t.visibility::text as visibility from pages p join teamspaces t on t.id = p.teamspace_id where p.id = ${s.tableId}`);
  const warnings: string[] = [];
  if (cal.shareMode === "domain" && (vis?.visibility === "private" || vis?.visibility === "closed") && draft.titleMode !== "busy_only") warnings.push(PRIVATE_WARNING);
  if (count > 2000) warnings.push(BIG_WARNING);
  return { count, samples: built, warnings, colour: s.colour };
}

export type SourcePushPatch = { pushEnabled: boolean; pushCalendarId?: string; pushTitleMode?: PushTitleMode };

/**
 * Start or stop pushing. Starting needs a live, active push calendar of this workspace (so a Member can only ever pick one an
 * Admin made) and sets "backfilling" in one update; the backfill then queues every dated row. Stopping queues every event for removal.
 */
export async function applySourcePush(s: PushSource, patch: SourcePushPatch, actorId: string, d?: PushDeps): Promise<{ queued: number }> {
  if (!patch.pushEnabled) {
    await db.update(calendarSources).set({ pushEnabled: false, pushStatus: "off", pushStatusReason: null, updatedBy: actorId, updatedAt: nowOf(d) }).where(eq(calendarSources.id, s.id));
    return { queued: await queueSourceRemoval(s.id, d) };
  }
  if (s.status === "broken") throw new PushError("Fix this source first, its date field or view is missing.");
  const calId = patch.pushCalendarId ?? s.pushCalendarId;
  if (!calId) throw new PushError("Pick a shared calendar.");
  if (s.pushEnabled && s.pushCalendarId && s.pushCalendarId !== calId) throw new PushError("Stop pushing before choosing another calendar.");
  const [cal] = await db.select().from(calendarPushCalendars).where(and(eq(calendarPushCalendars.id, calId), eq(calendarPushCalendars.workspaceId, s.workspaceId), isNull(calendarPushCalendars.deletedAt)));
  if (!cal) throw new PushError("That shared calendar doesn't exist. Ask an Admin to create one.");
  if (cal.status !== "active") throw new PushError("That shared calendar needs an Admin's attention first.");
  const modeChanged = s.pushEnabled && patch.pushTitleMode && patch.pushTitleMode !== s.pushTitleMode;
  const [next] = await db.update(calendarSources).set({ pushEnabled: true, pushCalendarId: cal.id, pushTitleMode: patch.pushTitleMode ?? s.pushTitleMode, pushStatus: "backfilling", pushStatusReason: null, updatedBy: actorId, updatedAt: nowOf(d) }).where(eq(calendarSources.id, s.id)).returning();
  if (modeChanged) await db.update(calendarPushItems).set({ status: "pending", attempts: 0, nextAttemptAt: null, payloadHash: null, updatedAt: nowOf(d) }).where(and(eq(calendarPushItems.sourceId, s.id), inArray(calendarPushItems.status, ["synced", "error"])));
  return runPushBackfill(next.id, d);
}
export class PushError extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
}

export type PushStatusView = {
  pushStatus: string; reason: string | null; calendarName: string | null; synced: number; waiting: number; failed: number; oldestWaiting: string | null; lastRunAt: string | null;
  failedRows: { itemId: string; rowId: string; title: string; reason: string }[];
};

export async function getCalendarPushStatus(s: PushSource): Promise<PushStatusView> {
  const counts = await db.select({ status: calendarPushItems.status, n: sql<number>`count(*)::int`, oldest: sql<Date | null>`min(${calendarPushItems.updatedAt})` }).from(calendarPushItems).where(eq(calendarPushItems.sourceId, s.id)).groupBy(calendarPushItems.status);
  const n = (k: string) => counts.find((c) => c.status === k)?.n ?? 0;
  const failed = await db.select({ itemId: calendarPushItems.id, rowId: calendarPushItems.rowId, title: pages.title, reason: calendarPushItems.lastError }).from(calendarPushItems).leftJoin(pages, eq(pages.id, calendarPushItems.rowId)).where(and(eq(calendarPushItems.sourceId, s.id), eq(calendarPushItems.status, "error"))).limit(50);
  const [cal] = s.pushCalendarId ? await db.select({ name: calendarPushCalendars.name }).from(calendarPushCalendars).where(eq(calendarPushCalendars.id, s.pushCalendarId)) : [];
  const oldest = counts.find((c) => c.status === "pending")?.oldest;
  return { pushStatus: s.pushStatus, reason: s.pushStatusReason, calendarName: cal?.name ?? null, synced: n("synced"), waiting: n("pending"), failed: n("error"), oldestWaiting: oldest ? new Date(oldest).toISOString() : null, lastRunAt: s.pushLastRunAt?.toISOString() ?? null, failedRows: failed.map((f) => ({ itemId: f.itemId, rowId: f.rowId, title: f.title || "Untitled", reason: f.reason ?? "Google could not save this event." })) };
}

/** The failed row goes back in the queue. */
export async function retryPushItem(itemId: string, sourceId: string): Promise<boolean> {
  const r = await db.update(calendarPushItems).set({ status: "pending", attempts: 0, nextAttemptAt: null, lastError: null, updatedAt: new Date() }).where(and(eq(calendarPushItems.id, itemId), eq(calendarPushItems.sourceId, sourceId))).returning({ id: calendarPushItems.id });
  return r.length > 0;
}
