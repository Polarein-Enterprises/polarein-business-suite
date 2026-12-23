/*
 * 7.5 GW-2 / GW-14: the person's Google connection (user_connections, provider "google") as the Connected apps page and the
 * Google features see it. PRD names map as: google_connections = user_connections, markConnectionBroken,
 * revokeGoogleConnection, getMyGoogleStatus (docs/spec/7.5-build-plan.md section 2). Tokens are never read here except to
 * revoke them at Google, and nothing returned from this file holds one. No "server-only": the collab process loads it too.
 * Import rule: this file must not import server/calendar or server/meetings at the top (platforms.ts imports it).
 */
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { asSystem } from "../db/tenant";
import { googleCaps, googleFeatures, type GoogleCaps, type GoogleFeature } from "../../lib/google-scopes";
import { db, schema } from "../db";
import { open } from "../secret-box";
import { translator } from "../../i18n/translator";
import { localesFor } from "../recipient-words";

const { userConnections: uc, notifications, pages, driveAccessCache } = schema;
type Fetch = typeof fetch;
const clearDriveCaches = async (userId: string) => (await import("./drive-folder-block")).clearDriveCachesFor(userId); // dynamic: drive-list reaches this file through fetch.ts
const WEEK = 7 * 24 * 3600_000;
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export type BrokenCode = "invalid_grant" | "unauthorized" | "insufficient_scope" | "error";
export const BROKEN_TEXT: Record<BrokenCode, string> = {
  invalid_grant: "Google no longer accepts this connection.",
  unauthorized: "Google no longer accepts this connection.",
  insufficient_scope: "Google didn't grant a permission PBS needs.",
  error: "Google returned an error for this connection.",
};

export type GoogleStatus = {
  /** "disconnected" is no row at all. connected = PRD active, needs_reconnect = expired or error. */
  state: "connected" | "needs_reconnect" | "disconnected";
  email: string | null;
  caps: GoogleCaps | null;
  features: GoogleFeature[];
  lastErrorCode: string | null;
};

/** What the page shows for one person. Never returns token data. */
export async function getMyGoogleStatus(workspaceId: string, userId: string): Promise<GoogleStatus> {
  const [c] = await db.select({ email: uc.accountEmail, status: uc.status, scopes: uc.scopes, code: uc.lastErrorCode }).from(uc).where(and(eq(uc.workspaceId, workspaceId), eq(uc.userId, userId), eq(uc.provider, "google")));
  if (!c || c.status === "revoked") return { state: "disconnected", email: null, caps: null, features: googleFeatures(null), lastErrorCode: null };
  const caps = googleCaps(c.scopes);
  const state = c.status === "connected" ? "connected" : "needs_reconnect";
  // Needing a reconnect switches every feature off: nothing works until the person connects again.
  return { state, email: c.email, caps, features: googleFeatures(state === "connected" ? caps : null).map((f) => (state === "needs_reconnect" ? { ...f, reason: "Reconnect Google" } : f)), lastErrorCode: c.code };
}

/**
 * Google refused the stored grant. Sets the connection to "expired" (needs a reconnect), keeps the reason and time, and sends the
 * Inbox notice: the first one per lost connection, then at most one a week (reconnect_notified_at). It does NOT touch the calendar
 * cache: a 401 or invalid_grant leaves the person's events greyed under the Reconnect banner (7.4), and only an explicit
 * disconnect wipes them (revokeGoogleConnection). `by` is the connection id or the person.
 */
export async function markConnectionBroken(by: { connectionId: string } | { userId: string }, code: BrokenCode, now: Date = new Date()): Promise<void> {
  const where = "connectionId" in by ? eq(uc.id, by.connectionId) : and(eq(uc.userId, by.userId), eq(uc.provider, "google"));
  const [c] = await db.update(uc).set({ status: "expired", lastError: BROKEN_TEXT[code], lastErrorCode: code, lastErrorAt: now, updatedAt: now }).where(and(where, eq(uc.provider, "google"))).returning();
  if (!c) return;
  await clearDriveCaches(c.userId);
  await db.delete(driveAccessCache).where(eq(driveAccessCache.connectionId, c.id)); // answers from before Google refused us must not be trusted
  const due = !c.reconnectNotifiedAt || now.getTime() - c.reconnectNotifiedAt.getTime() >= WEEK;
  if (!due) return;
  const [page] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.workspaceId, c.workspaceId), eq(pages.ownerId, c.userId), isNull(pages.deletedAt))).limit(1);
  if (!page) return; // nothing of theirs to hang it on; the banners on Calendar and Connected apps still show
  // The first notice uses the same source id as the Calendar alert (7.4), so the two never double up.
  const first = !c.reconnectNotifiedAt;
  const sourceId = first ? `calendar-reconnect:${c.id}:${c.connectedAt.getTime()}` : `google-reconnect:${c.id}:${Math.floor(now.getTime() / WEEK)}`;
  const locale = await localesFor(db, [c.userId]);
  const t = translator(locale(c.userId).language, "server.google");
  await db.insert(notifications).values({ workspaceId: c.workspaceId, userId: c.userId, actorId: null, pageId: page.id, kind: "google_reconnect", sourceId, detail: { subject: t("renew"), message: t("reconnectInApps"), label: "Google", href: "/settings/connected-apps" } as never }).onConflictDoNothing();
  await db.update(uc).set({ reconnectNotifiedAt: now }).where(eq(uc.id, c.id));
}

/**
 * Explicit disconnect: asks Google to revoke the refresh token (a "token already invalid" answer is fine), stops the person's
 * calendar watches and deletes their calendar cache, then deletes the connection and its sealed tokens. Pages and Drive/Calendar
 * data in Google are untouched. `f` is injectable so tests never reach Google.
 */
export async function revokeGoogleConnection(workspaceId: string, userId: string, f: Fetch = fetch): Promise<{ revoked: boolean }> {
  const [c] = await db.select({ id: uc.id, refresh: uc.refreshSealed, sub: uc.googleSub, email: uc.accountEmail }).from(uc).where(and(eq(uc.workspaceId, workspaceId), eq(uc.userId, userId), eq(uc.provider, "google")));
  if (!c) return { revoked: false };
  // First, while the token still works (it stops the watches at Google). Dynamic import: calendar/sync reaches platforms.ts, which imports this file.
  await (await import("../calendar/sync")).removeCalendarDataForUser(userId).catch((e) => console.error("[google] calendar cleanup", e instanceof Error ? e.message : e));
  // R36-E: Google's consent is the account's, not this row's. While the same account is connected in another organisation,
  // revoking would cut that one off too, so only this row goes. (Before 7.5 no account id was kept: the address then.)
  const [elsewhere] = await asSystem(() =>
    db.select({ id: uc.id }).from(uc).where(and(eq(uc.provider, "google"), ne(uc.id, c.id), ne(uc.status, "revoked"), sql`case when ${uc.googleSub} is not null and ${c.sub}::text is not null then ${uc.googleSub} = ${c.sub} else lower(${uc.accountEmail}) = lower(${c.email}) end`)).limit(1),
  );
  if (c.refresh && !elsewhere) {
    try {
      await f(REVOKE_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: open(c.refresh) }), signal: AbortSignal.timeout(10_000) });
    } catch {
      // Unreachable or unreadable: the grant can still be removed in the person's Google account page.
    }
  }
  await db.delete(uc).where(eq(uc.id, c.id));
  await clearDriveCaches(userId);
  return { revoked: true };
}

export type GoogleHealth = { connected: number; needsReconnect: number; driveViewOnly: number; needReconnectNames: string[]; clientIdTail: string | null };
/** Admin overview (GW-2 logic 9). Counts and names only; the client id is shown as its last 6 characters; no secrets. */
export async function getGoogleHealth(workspaceId: string, clientId: string | null): Promise<GoogleHealth> {
  const rows = await db.select({ status: uc.status, scopes: uc.scopes, name: schema.users.name, email: schema.users.email }).from(uc).innerJoin(schema.users, eq(schema.users.id, uc.userId)).where(and(eq(uc.workspaceId, workspaceId), eq(uc.provider, "google")));
  const live = rows.filter((r) => r.status === "connected");
  return {
    connected: live.length,
    needsReconnect: rows.filter((r) => r.status === "expired" || r.status === "error").length,
    driveViewOnly: live.filter((r) => { const c = googleCaps(r.scopes); return c.driveRead && !c.driveWrite; }).length,
    needReconnectNames: rows.filter((r) => r.status === "expired" || r.status === "error").map((r) => r.name || r.email).slice(0, 20),
    clientIdTail: clientId && clientId.length >= 6 ? clientId.slice(-6) : null,
  };
}

export type GoogleGrant = { email: string | null; sub: string | null; scopes: string[]; accessSealed: string; refreshSealed: string; expiresAt: Date };
/**
 * Saves a finished Google consent for this person. If they connected a DIFFERENT Google account this time (another `sub`, or,
 * for a connection made before 7.5, another email), the old account's cached data goes first: the calendar cache (with its
 * watches stopped while the old token still works) and the Drive access answers. Otherwise they would see the old account's
 * events under the new one. Same account: nothing is wiped, scopes and tokens are replaced.
 */
export async function saveGoogleConnection(who: { workspaceId: string; userId: string }, g: GoogleGrant): Promise<{ switched: boolean }> {
  const [old] = await db.select({ id: uc.id, sub: uc.googleSub, email: uc.accountEmail }).from(uc).where(and(eq(uc.userId, who.userId), eq(uc.provider, "google")));
  const switched = !!old && (old.sub && g.sub ? old.sub !== g.sub : !!old.email && !!g.email && old.email.toLowerCase() !== g.email.toLowerCase());
  if (old && switched) {
    await (await import("../calendar/sync")).removeCalendarDataForUser(who.userId).catch((e) => console.error("[google] calendar cleanup", e instanceof Error ? e.message : e));
    await db.delete(driveAccessCache).where(eq(driveAccessCache.connectionId, old.id));
    await clearDriveCaches(who.userId);
  }
  const now = new Date();
  const v = { workspaceId: who.workspaceId, userId: who.userId, provider: "google" as const, accountEmail: g.email, scopes: g.scopes, accessSealed: g.accessSealed, refreshSealed: g.refreshSealed, expiresAt: g.expiresAt, status: "connected" as const, lastError: null, lastErrorCode: null, lastErrorAt: null, reconnectNotifiedAt: null, revokedAt: null, lastUsedAt: now, connectedAt: now, updatedAt: now, ...(g.sub ? { googleSub: g.sub } : {}), ...(switched ? { recentFolders: [] } : {}) };
  await db.insert(uc).values(v).onConflictDoUpdate({ target: [uc.userId, uc.provider], set: v });
  return { switched: !!switched };
}
