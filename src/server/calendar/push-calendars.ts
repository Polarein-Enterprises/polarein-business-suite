/*
 * 7.4 Calendar, outbound: the firm's shared Google calendars (PBS-7.4.5, PRD logic 1, 13). Admin only: create with ACL, edit
 * sharing, take over, remove. Every ACL call passes sendNotifications=false, so nothing is ever emailed. No "server-only":
 * db tests load it. Reconcile ("Check now") lives in push.ts next to the queue.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { MeetingError } from "../meetings/core";
import type { PlatformCtx } from "../meetings/platforms";
import { calendarFetch, GoogleReconnect, INTERACTIVE_BACKOFF_MS } from "./google";
import { ownerCtx, type PushDeps } from "./push";

const { calendarPushCalendars, calendarSources, calendarPushItems, userConnections, users } = schema;
type Actor = { id: string; workspaceId: string; role: string; email: string };

export const isAdmin = (u: Pick<Actor, "role">) => u.role === "owner" || u.role === "admin";
export function requireAdminActor(u: Pick<Actor, "role">) {
  if (!isAdmin(u)) throw new MeetingError("FORBIDDEN", "Only organisation owners and admins can manage shared calendars.");
}

/** The Admin's own live Google connection (id for owner_connection_id, ctx for calls, address for the domain). */
async function myGoogle(u: Actor) {
  const [c] = await db.select().from(userConnections).where(and(eq(userConnections.userId, u.id), eq(userConnections.workspaceId, u.workspaceId), eq(userConnections.provider, "google")));
  if (!c || c.status !== "connected") throw new GoogleReconnect("Connect your Google account first (Settings ▸ Keys & connections).");
  const ctx: PlatformCtx = { workspaceId: u.workspaceId, userId: u.id, email: u.email };
  return { id: c.id, ctx, email: (c.accountEmail ?? u.email).toLowerCase() };
}

/** An Admin is waiting: fail soon. The nightly sharing check passes the long back-off itself (server/calendar-push.ts). */
const quick = (d?: PushDeps) => ({ backoffMs: INTERACTIVE_BACKOFF_MS, ...d?.google });

async function gcall(ctx: PlatformCtx, path: string, init: Parameters<typeof calendarFetch>[2], d?: PushDeps) {
  const res = await calendarFetch(ctx, path, init, quick(d));
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    const msg = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
    throw new MeetingError("VALIDATION", msg ? `Google said: ${msg}` : `Google refused (${res.status}).`);
  }
  return res;
}

const acl = (id: string) => `/calendars/${encodeURIComponent(id)}/acl`;
type Rule = { id?: string; role: string; scope: { type: string; value?: string } };

/** What the calendar's ACL should hold besides its owner: readers by mode, every other active Admin as writer. */
async function wanted(u: Pick<Actor, "workspaceId">, mode: "domain" | "people", emails: string[], ownerEmail: string): Promise<Rule[]> {
  const readers: Rule[] = mode === "domain" ? [{ role: "reader", scope: { type: "domain", value: ownerEmail.split("@")[1] } }] : emails.map((e) => ({ role: "reader", scope: { type: "user", value: e.toLowerCase() } }));
  const admins = await db.select({ email: users.email }).from(users).where(and(eq(users.workspaceId, u.workspaceId), eq(users.active, true), sql`${users.role} in ('owner','admin')`));
  const writers: Rule[] = admins.map((a) => a.email.toLowerCase()).filter((e) => e !== ownerEmail).map((e) => ({ role: "writer", scope: { type: "user", value: e } }));
  return [...readers, ...writers];
}
const key = (r: Rule) => `${r.scope.type}:${(r.scope.value ?? "").toLowerCase()}`;

/** The Google address that owns the calendar. */
const ownerEmail = async (cal: { ownerConnectionId: string | null }, fallback: string) =>
  ((await db.select({ e: userConnections.accountEmail }).from(userConnections).where(eq(userConnections.id, cal.ownerConnectionId ?? "00000000-0000-0000-0000-000000000000")))[0]?.e ?? fallback).toLowerCase();

/** Brings the ACL to what `wanted` says. Takes back readers nobody lists any more and the editor right of people here who are no longer Admins; the owner and editors added in Google from outside are left. */
async function syncAcl(ctx: PlatformCtx, cal: { workspaceId: string; googleId: string }, mode: "domain" | "people", emails: string[], ownerEmail: string, d?: PushDeps) {
  const want = await wanted({ workspaceId: cal.workspaceId }, mode, emails, ownerEmail);
  const list = await gcall(ctx, acl(cal.googleId), {}, d);
  const have = ((await list.json()) as { items?: (Rule & { id: string })[] }).items ?? [];
  const ours = new Set((await db.select({ email: users.email }).from(users).where(eq(users.workspaceId, cal.workspaceId))).map((x) => x.email.toLowerCase()));
  const wantKeys = new Set(want.map(key));
  for (const h of have) {
    const email = (h.scope.value ?? "").toLowerCase();
    if (h.role === "owner" || email === ownerEmail || wantKeys.has(key(h))) continue;
    if (h.role === "reader" || (h.role === "writer" && h.scope.type === "user" && ours.has(email))) await gcall(ctx, `${acl(cal.googleId)}/${encodeURIComponent(h.id)}?sendNotifications=false`, { method: "DELETE" }, d);
  }
  const held = new Map(have.map((h) => [key(h), h.role]));
  for (const r of want) if (held.get(key(r)) !== r.role && held.get(key(r)) !== "owner") await gcall(ctx, `${acl(cal.googleId)}?sendNotifications=false`, { method: "POST", json: r }, d);
}

/** The nightly check and "Check now": an Admin demoted or removed since the last save loses the editor right. */
export async function reconcilePushAcl(pushCalendarId: string, d?: PushDeps) {
  const [cal] = await db.select().from(calendarPushCalendars).where(and(eq(calendarPushCalendars.id, pushCalendarId), isNull(calendarPushCalendars.deletedAt)));
  const ctx = cal && (await ownerCtx(cal));
  if (!cal || !ctx) return;
  await syncAcl(ctx, cal, cal.shareMode, cal.sharedWithEmails, await ownerEmail(cal, ctx.email), d);
}

export type PushCalendarInput = { name: string; shareMode: "domain" | "people"; emails: string[] };

export async function createPushCalendar(u: Actor, input: PushCalendarInput, d?: PushDeps) {
  requireAdminActor(u);
  const g = await myGoogle(u);
  const tz = ((await db.execute<{ tz: string | null }>(sql`select settings ->> 'workspace.timezone' as tz from workspaces where id = ${u.workspaceId}`))[0]?.tz) || "Asia/Kolkata";
  const res = await gcall(g.ctx, "/calendars", { method: "POST", json: { summary: input.name, timeZone: tz } }, { ...d, google: { ...d?.google, backoffMs: [] } });
  const created = (await res.json()) as { id?: string };
  if (!created.id) throw new MeetingError("VALIDATION", "Google did not create the calendar.");
  try {
    for (const r of await wanted(u, input.shareMode, input.emails, g.email)) await gcall(g.ctx, `${acl(created.id)}?sendNotifications=false`, { method: "POST", json: r }, d);
  } catch (e) {
    await calendarFetch(g.ctx, `/calendars/${encodeURIComponent(created.id)}`, { method: "DELETE" }, quick(d)).catch(() => null); // no half-shared calendar left behind
    throw e;
  }
  const [row] = await db.insert(calendarPushCalendars).values({ workspaceId: u.workspaceId, name: input.name, googleId: created.id, ownerConnectionId: g.id, timeZone: tz, shareMode: input.shareMode, sharedWithEmails: input.shareMode === "people" ? input.emails.map((e) => e.toLowerCase()) : [], createdBy: u.id }).returning();
  return row;
}

async function load(u: Actor, id: string) {
  const [cal] = await db.select().from(calendarPushCalendars).where(and(eq(calendarPushCalendars.id, id), eq(calendarPushCalendars.workspaceId, u.workspaceId), isNull(calendarPushCalendars.deletedAt)));
  if (!cal) throw new MeetingError("NOT_FOUND", "That shared calendar doesn't exist.");
  return cal;
}

export async function updatePushCalendar(u: Actor, id: string, patch: Partial<PushCalendarInput>, d?: PushDeps) {
  requireAdminActor(u);
  const cal = await load(u, id);
  const ctx = (await ownerCtx(cal)) ?? (await myGoogle(u)).ctx; // any Admin is a writer, so the owner isn't required
  const mode = patch.shareMode ?? cal.shareMode;
  const emails = patch.emails ?? cal.sharedWithEmails;
  if (patch.name && patch.name !== cal.name) await gcall(ctx, `/calendars/${encodeURIComponent(cal.googleId)}`, { method: "PATCH", json: { summary: patch.name } }, d);
  if (patch.shareMode || patch.emails) {
    await syncAcl(ctx, cal, mode, emails, await ownerEmail(cal, u.email), d);
  }
  const [row] = await db.update(calendarPushCalendars).set({ ...(patch.name ? { name: patch.name } : {}), shareMode: mode, sharedWithEmails: mode === "people" ? emails.map((e) => e.toLowerCase()) : [], updatedAt: new Date() }).where(eq(calendarPushCalendars.id, id)).returning();
  return row;
}

/** Another Admin becomes the owner. A harmless write (the calendar's own name) proves they can write first. */
export async function takeOverPushCalendar(u: Actor, id: string, d?: PushDeps) {
  requireAdminActor(u);
  const cal = await load(u, id);
  const g = await myGoogle(u);
  const res = await calendarFetch(g.ctx, `/calendars/${encodeURIComponent(cal.googleId)}`, { method: "PATCH", json: { summary: cal.name } }, quick(d));
  if (!res.ok) throw new MeetingError("FORBIDDEN", "You can't write to this calendar in Google. Ask the person who made it to share it with you as an editor.");
  await db.update(calendarPushCalendars).set({ ownerConnectionId: g.id, status: "active", statusReason: null, lastReconciledAt: null, updatedAt: new Date() }).where(eq(calendarPushCalendars.id, id));
  await db.update(calendarSources).set({ pushStatus: "active", pushStatusReason: null, updatedAt: new Date() }).where(and(eq(calendarSources.pushCalendarId, id), eq(calendarSources.pushStatus, "paused"), eq(calendarSources.pushEnabled, true)));
  return load(u, id);
}

/** The calendar leaves the app; its sources stop pushing; events at Google stay where they are. */
export async function removePushCalendar(u: Actor, id: string) {
  requireAdminActor(u);
  await load(u, id);
  await db.transaction(async (tx) => {
    await tx.update(calendarSources).set({ pushEnabled: false, pushCalendarId: null, pushStatus: "off", pushStatusReason: null, updatedAt: new Date() }).where(eq(calendarSources.pushCalendarId, id));
    await tx.update(calendarPushItems).set({ status: "removed", nextAttemptAt: null, updatedAt: new Date() }).where(eq(calendarPushItems.pushCalendarId, id));
    await tx.update(calendarPushCalendars).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(calendarPushCalendars.id, id));
  });
}

export type PushCalendarCard = { id: string; name: string; status: string; statusReason: string | null; shareMode?: "domain" | "people"; emails?: string[]; lastReconciledAt?: string | null; ownerName?: string | null; sources?: number };

/** Admins see everything; everyone else only the id, name and state they need to pick one in the push dialog. */
export async function listPushCalendars(u: Actor): Promise<PushCalendarCard[]> {
  const rows = await db.select().from(calendarPushCalendars).where(and(eq(calendarPushCalendars.workspaceId, u.workspaceId), isNull(calendarPushCalendars.deletedAt))).orderBy(calendarPushCalendars.createdAt);
  if (!isAdmin(u)) return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, statusReason: null }));
  const owners = new Map((await db.select({ id: userConnections.id, name: users.name }).from(userConnections).innerJoin(users, eq(users.id, userConnections.userId)).where(eq(userConnections.workspaceId, u.workspaceId))).map((o) => [o.id, o.name]));
  const counts = new Map((await db.select({ id: calendarSources.pushCalendarId, n: sql<number>`count(*)::int` }).from(calendarSources).where(and(eq(calendarSources.workspaceId, u.workspaceId), eq(calendarSources.pushEnabled, true), isNull(calendarSources.deletedAt))).groupBy(calendarSources.pushCalendarId)).map((c) => [c.id, c.n]));
  return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, statusReason: r.statusReason, shareMode: r.shareMode, emails: r.sharedWithEmails, lastReconciledAt: r.lastReconciledAt?.toISOString() ?? null, ownerName: r.ownerConnectionId ? (owners.get(r.ownerConnectionId) ?? null) : null, sources: counts.get(r.id) ?? 0 }));
}
