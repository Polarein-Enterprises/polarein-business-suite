/*
 * 7.3 phase B: video-meeting platforms. Each adapter turns a meeting into a join link and returns a LinkResult; it never
 * throws to the UI (provider errors become plain-language messages) and never invents a link. Jitsi needs nothing;
 * Google Meet needs the admin's OAuth client plus the person's own Google connection; Zoom and Teams use the
 * organisation's server-to-server app. `f` is injectable so tests run against a stub, never a real provider.
 */
import { and, eq } from "drizzle-orm";
import { jitsiUrl, PLATFORM_LABEL, type PlatformId } from "../../lib/integrations";
import { db, schema } from "../db";
import { ENDPOINTS, getCredential, msToken, zoomToken } from "../integrations";
import { open, seal } from "../secret-box";

type Fetch = typeof fetch;
export type PlatformCtx = { workspaceId: string; userId: string; email: string };
export type LinkInput = { title: string; startsAt: Date; endsAt: Date; timeZone: string; attendeeEmails: string[]; /** Started now (not planned): Google Meet then makes a bare space instead of a calendar event. */ instant?: boolean };
export type LinkResult =
  | { ok: true; joinUrl: string; platformMeetingId: string; externalEventId?: string; externalCalendarId?: string }
  | { ok: false; reason: "needs_key" | "needs_connection" | "failed"; message: string };
export type Availability = { state: "ready" | "needs_key" | "needs_connection"; hint: string };

const KEYS = "Add your {p} key in Settings ▸ Keys & connections";
const needKey = (p: string) => ({ ok: false as const, reason: "needs_key" as const, message: KEYS.replace("{p}", p) });
const failed = (message: string): LinkResult => ({ ok: false, reason: "failed", message });
const { userConnections: uc } = schema;

/* Google: the person's connection ------------------------------------------------------------------------------ */

export const MEET_SPACE_SCOPE = "https://www.googleapis.com/auth/meetings.space.created";
export const GOOGLE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/calendar.events", MEET_SPACE_SCOPE];
const connection = async (ctx: PlatformCtx) => (await db.select().from(uc).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "google"))))[0] ?? null;

/** A valid access token for the person, refreshed when it is about to expire; marks the connection expired on invalid_grant. */
export async function googleAccessToken(ctx: PlatformCtx, f: Fetch = fetch): Promise<{ ok: true; token: string } | { ok: false; reason: "needs_key" | "needs_connection" | "failed"; message: string }> {
  const cred = await getCredential(ctx.workspaceId, "google");
  if (!cred) return needKey("Google OAuth client");
  const c = await connection(ctx);
  if (!c || c.status !== "connected" || !c.refreshSealed) return { ok: false, reason: "needs_connection", message: c ? "Your Google connection expired. Connect Google again." : "Connect your Google account to create Meet links." };
  try {
    if (c.accessSealed && c.expiresAt && c.expiresAt.getTime() - Date.now() > 60_000) return { ok: true, token: open(c.accessSealed) };
    const r = await f(ENDPOINTS.googleToken, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: open(c.refreshSealed), client_id: cred.values.clientId, client_secret: cred.values.clientSecret }).toString(), signal: AbortSignal.timeout(15_000) });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!r.ok || !j.access_token) {
      if (j.error === "invalid_grant") {
        await db.update(uc).set({ status: "expired", lastError: "Google no longer accepts this connection.", updatedAt: new Date() }).where(eq(uc.id, c.id));
        return { ok: false, reason: "needs_connection", message: "Your Google connection expired. Connect Google again." };
      }
      return { ok: false, reason: "failed", message: "Google didn't accept the request to refresh your connection. Try again, or connect Google again." };
    }
    await db.update(uc).set({ accessSealed: seal(j.access_token), expiresAt: new Date(Date.now() + (j.expires_in ?? 3600) * 1000), updatedAt: new Date() }).where(eq(uc.id, c.id));
    return { ok: true, token: j.access_token };
  } catch {
    return { ok: false, reason: "failed", message: "Your Google connection can't be read. Connect Google again." };
  }
}

/* Microsoft: the person's own connection (optional; without it Teams uses the organisation's app) ------------------ */

export const MS_SCOPES = ["openid", "email", "offline_access", "https://graph.microsoft.com/OnlineMeetings.ReadWrite"];

/** The person's delegated Microsoft token, refreshed when about to expire; null when they have not connected. An expired grant marks the connection expired and returns null so the organisation app takes over. */
export async function microsoftAccessToken(ctx: PlatformCtx, f: Fetch = fetch): Promise<string | null> {
  const cred = await getCredential(ctx.workspaceId, "microsoft");
  const [c] = await db.select().from(uc).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "microsoft")));
  if (!cred || !c || c.status !== "connected" || !c.refreshSealed) return null;
  try {
    if (c.accessSealed && c.expiresAt && c.expiresAt.getTime() - Date.now() > 60_000) return open(c.accessSealed);
    const r = await f(ENDPOINTS.msToken(cred.values.tenantId), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: open(c.refreshSealed), client_id: cred.values.clientId, client_secret: cred.values.clientSecret, scope: MS_SCOPES.join(" ") }).toString(), signal: AbortSignal.timeout(15_000) });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
    if (!r.ok || !j.access_token) {
      if (j.error === "invalid_grant") await db.update(uc).set({ status: "expired", lastError: "Microsoft no longer accepts this connection.", updatedAt: new Date() }).where(eq(uc.id, c.id));
      return null;
    }
    await db.update(uc).set({ accessSealed: seal(j.access_token), ...(j.refresh_token ? { refreshSealed: seal(j.refresh_token) } : {}), expiresAt: new Date(Date.now() + (j.expires_in ?? 3600) * 1000), updatedAt: new Date() }).where(eq(uc.id, c.id));
    return j.access_token;
  } catch {
    return null;
  }
}

/** Where to call Graph and with which token: the person's own (`/me`) when connected, else the organisation app acting for their email. */
async function graphFor(ctx: PlatformCtx, f: Fetch): Promise<{ ok: true; base: string; token: string } | { ok: false; message: string; reason: "needs_key" | "failed" }> {
  const own = await microsoftAccessToken(ctx, f);
  if (own) return { ok: true, base: "https://graph.microsoft.com/v1.0/me", token: own };
  const cred = await getCredential(ctx.workspaceId, "microsoft");
  if (!cred) return { ok: false, reason: "needs_key", message: KEYS.replace("{p}", "Microsoft Teams") };
  const t = await msToken(cred.values, f);
  return t.ok ? { ok: true, base: `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(ctx.email)}`, token: t.token } : { ok: false, reason: "failed", message: t.message };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type GEvent = { id?: string; hangoutLink?: string; conferenceData?: { conferenceId?: string; entryPoints?: { entryPointType?: string; uri?: string }[]; createRequest?: { status?: { statusCode?: string } } } };
const meetUrl = (e: GEvent) => e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;

/* Adapters ------------------------------------------------------------------------------------------------------ */

/** The provider-side ids stored on the meeting, needed to change or cancel what createLink made. */
export type EventRef = { externalEventId: string | null; platformMeetingId: string | null };
export type SyncResult = { ok: true } | { ok: false; message: string };
/** What the provider says about the event now: active, deleted/cancelled there, or declined by the organiser. */
export type EventState = { ok: true; state: "active" | "cancelled" | "declined" } | { ok: false; message: string };

export interface MeetingPlatform {
  id: PlatformId;
  label: string;
  availability(ctx: PlatformCtx): Promise<Availability>;
  createLink(ctx: PlatformCtx, m: LinkInput, f?: Fetch): Promise<LinkResult>;
  /** Moves or renames the provider's event (never notifies anyone: sendUpdates=none). Missing for platforms with nothing to update. */
  updateLink?(ctx: PlatformCtx, ref: EventRef, m: LinkInput, f?: Fetch): Promise<SyncResult>;
  cancelLink?(ctx: PlatformCtx, ref: EventRef, f?: Fetch): Promise<SyncResult>;
  eventState?(ctx: PlatformCtx, ref: EventRef, f?: Fetch): Promise<EventState>;
}

const GCAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const unreachable = (p: string): { ok: false; message: string } => ({ ok: false, message: `${p} couldn't be reached. The meeting changed here but not there.` });

const jitsi: MeetingPlatform = {
  id: "jitsi",
  label: PLATFORM_LABEL.jitsi,
  availability: async () => ({ state: "ready", hint: "No keys needed" }),
  async createLink(ctx) {
    const url = jitsiUrl((await getCredential(ctx.workspaceId, "jitsi"))?.values.baseUrl);
    return { ok: true, joinUrl: url, platformMeetingId: url.split("/").pop()! };
  },
};

const google: MeetingPlatform = {
  id: "google_meet",
  label: PLATFORM_LABEL.google_meet,
  async availability(ctx) {
    if (!(await getCredential(ctx.workspaceId, "google"))) return { state: "needs_key", hint: "Add your Google OAuth client in Settings ▸ Keys & connections" };
    const c = await connection(ctx);
    return c?.status === "connected" ? { state: "ready", hint: c.accountEmail ?? "Connected" } : { state: "needs_connection", hint: "Connect your Google account" };
  },
  async createLink(ctx, m, f = fetch) {
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return t;
    const auth = { authorization: `Bearer ${t.token}`, "content-type": "application/json" };
    // A meeting started now needs no calendar event: a Meet space (no entry in anyone's calendar). Connections made before this scope existed, and any Meet API refusal, use the Calendar path below.
    if (m.instant && (await connection(ctx))?.scopes.includes(MEET_SPACE_SCOPE)) {
      try {
        const sr = await f("https://meet.googleapis.com/v2/spaces", { method: "POST", headers: auth, body: "{}", signal: AbortSignal.timeout(20_000) });
        const sp = sr.ok ? ((await sr.json().catch(() => ({}))) as { name?: string; meetingUri?: string }) : {};
        if (sp.meetingUri?.startsWith("https://meet.google.com/")) return { ok: true, joinUrl: sp.meetingUri, platformMeetingId: sp.name ?? "" };
      } catch {}
    }
    try {
      const body = {
        summary: m.title,
        start: { dateTime: m.startsAt.toISOString(), timeZone: m.timeZone },
        end: { dateTime: m.endsAt.toISOString(), timeZone: m.timeZone },
        attendees: m.attendeeEmails.map((email) => ({ email })),
        conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } },
      };
      // sendUpdates=none: Google would otherwise email every attendee address, clients included.
      const base = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
      const r = await f(`${base}?conferenceDataVersion=1&sendUpdates=none`, { method: "POST", headers: auth, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
      if (r.status === 401 || r.status === 403) return failed("Google refused to create the event. Connect Google again, and check the Calendar API is enabled for the OAuth client.");
      if (!r.ok) return failed("Google couldn't create the Meet link. Try again.");
      let e = (await r.json()) as GEvent;
      for (let i = 0; i < 3 && !meetUrl(e) && e.id && e.conferenceData?.createRequest?.status?.statusCode === "pending"; i++) {
        await sleep(1000);
        const g = await f(`${base}/${encodeURIComponent(e.id)}?conferenceDataVersion=1`, { headers: auth, signal: AbortSignal.timeout(15_000) });
        if (g.ok) e = (await g.json()) as GEvent;
      }
      const url = meetUrl(e);
      if (!url || !e.id) return failed("Google didn't return a Meet link. Try again.");
      return { ok: true, joinUrl: url, platformMeetingId: e.conferenceData?.conferenceId ?? e.id, externalEventId: e.id, externalCalendarId: "primary" };
    } catch {
      return failed("Google couldn't be reached. Try again.");
    }
  },
  async updateLink(ctx, ref, m, f = fetch) {
    if (!ref.externalEventId) return { ok: true };
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      const body = { summary: m.title, start: { dateTime: m.startsAt.toISOString(), timeZone: m.timeZone }, end: { dateTime: m.endsAt.toISOString(), timeZone: m.timeZone } };
      const r = await f(`${GCAL}/${encodeURIComponent(ref.externalEventId)}?sendUpdates=none`, { method: "PATCH", headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
      if (r.status === 404 || r.status === 410) return { ok: false, message: "The Google Calendar event was deleted there, so it wasn't updated." };
      return r.ok ? { ok: true } : { ok: false, message: "Google Calendar didn't accept the change. The meeting changed here but not there." };
    } catch {
      return unreachable("Google");
    }
  },
  async cancelLink(ctx, ref, f = fetch) {
    if (!ref.externalEventId) return { ok: true };
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      const r = await f(`${GCAL}/${encodeURIComponent(ref.externalEventId)}?sendUpdates=none`, { method: "DELETE", headers: { authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(20_000) });
      return r.ok || r.status === 404 || r.status === 410 ? { ok: true } : { ok: false, message: "Google Calendar didn't remove the event. Remove it there by hand." };
    } catch {
      return unreachable("Google");
    }
  },
  async eventState(ctx, ref, f = fetch) {
    if (!ref.externalEventId) return { ok: true, state: "active" };
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      const r = await f(`${GCAL}/${encodeURIComponent(ref.externalEventId)}`, { headers: { authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(15_000) });
      if (r.status === 404 || r.status === 410) return { ok: true, state: "cancelled" };
      if (!r.ok) return { ok: false, message: "Google Calendar couldn't be read." };
      const e = (await r.json()) as { status?: string; attendees?: { self?: boolean; responseStatus?: string }[] };
      if (e.status === "cancelled") return { ok: true, state: "cancelled" };
      return { ok: true, state: e.attendees?.some((a) => a.self && a.responseStatus === "declined") ? "declined" : "active" };
    } catch {
      return unreachable("Google");
    }
  },
};

const zoom: MeetingPlatform = {
  id: "zoom",
  label: PLATFORM_LABEL.zoom,
  availability: async (ctx) => ((await getCredential(ctx.workspaceId, "zoom")) ? { state: "ready", hint: "Connected by your admin" } : { state: "needs_key", hint: "Add your Zoom key in Settings ▸ Keys & connections" }),
  async createLink(ctx, m, f = fetch) {
    const cred = await getCredential(ctx.workspaceId, "zoom");
    if (!cred) return needKey("Zoom");
    const t = await zoomToken(cred.values, f);
    if (!t.ok) return failed(t.message);
    try {
      const r = await f(`https://api.zoom.us/v2/users/${encodeURIComponent(ctx.email)}/meetings`, {
        method: "POST",
        headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json" },
        body: JSON.stringify({ topic: m.title, type: 2, start_time: m.startsAt.toISOString().replace(/\.\d+Z$/, "Z"), duration: Math.max(15, Math.round((m.endsAt.getTime() - m.startsAt.getTime()) / 60_000)), timezone: m.timeZone, settings: { join_before_host: true } }),
        signal: AbortSignal.timeout(20_000),
      });
      const j = (await r.json().catch(() => ({}))) as { id?: number | string; join_url?: string; code?: number };
      if (r.status === 404 || j.code === 1001) return failed(`Zoom has no user with the email ${ctx.email}. Zoom meetings are created for people in your Zoom account.`);
      if (!r.ok || !j.join_url) return failed("Zoom couldn't create the meeting. Check the app's meeting:write scope, then try again.");
      return { ok: true, joinUrl: j.join_url, platformMeetingId: String(j.id ?? "") };
    } catch {
      return failed("Zoom couldn't be reached. Try again.");
    }
  },
  async updateLink(ctx, ref, m, f = fetch) {
    if (!ref.platformMeetingId) return { ok: true };
    const cred = await getCredential(ctx.workspaceId, "zoom");
    if (!cred) return { ok: false, message: "Zoom isn't set up, so the Zoom meeting wasn't updated." };
    const t = await zoomToken(cred.values, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      const r = await f(`https://api.zoom.us/v2/meetings/${encodeURIComponent(ref.platformMeetingId)}`, { method: "PATCH", headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json" }, body: JSON.stringify({ topic: m.title, start_time: m.startsAt.toISOString().replace(/\.\d+Z$/, "Z"), duration: Math.max(15, Math.round((m.endsAt.getTime() - m.startsAt.getTime()) / 60_000)), timezone: m.timeZone }), signal: AbortSignal.timeout(20_000) });
      return r.ok ? { ok: true } : { ok: false, message: "Zoom didn't accept the change. The meeting changed here but not there." };
    } catch {
      return unreachable("Zoom");
    }
  },
  async cancelLink(ctx, ref, f = fetch) {
    if (!ref.platformMeetingId) return { ok: true };
    const cred = await getCredential(ctx.workspaceId, "zoom");
    if (!cred) return { ok: false, message: "Zoom isn't set up, so the Zoom meeting wasn't cancelled." };
    const t = await zoomToken(cred.values, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      const r = await f(`https://api.zoom.us/v2/meetings/${encodeURIComponent(ref.platformMeetingId)}?schedule_for_reminder=false`, { method: "DELETE", headers: { authorization: `Bearer ${t.token}` }, signal: AbortSignal.timeout(20_000) });
      return r.ok || r.status === 404 ? { ok: true } : { ok: false, message: "Zoom didn't cancel the meeting. Cancel it in Zoom by hand." };
    } catch {
      return unreachable("Zoom");
    }
  },
};

const teams: MeetingPlatform = {
  id: "teams",
  label: PLATFORM_LABEL.teams,
  availability: async (ctx) => {
    if (!(await getCredential(ctx.workspaceId, "microsoft"))) return { state: "needs_key", hint: "Add your Microsoft Teams key in Settings ▸ Keys & connections" };
    return (await microsoftAccessToken(ctx)) ? { state: "ready", hint: "Your Microsoft account" } : { state: "ready", hint: "Connected by your admin" };
  },
  async createLink(ctx, m, f = fetch) {
    const g = await graphFor(ctx, f);
    if (!g.ok) return g.reason === "needs_key" ? needKey("Microsoft Teams") : failed(g.message);
    try {
      const r = await f(`${g.base}/onlineMeetings`, {
        method: "POST",
        headers: { authorization: `Bearer ${g.token}`, "content-type": "application/json" },
        body: JSON.stringify({ subject: m.title, startDateTime: m.startsAt.toISOString(), endDateTime: m.endsAt.toISOString() }),
        signal: AbortSignal.timeout(20_000),
      });
      const j = (await r.json().catch(() => ({}))) as { id?: string; joinWebUrl?: string };
      if (r.status === 403) return failed(g.base.endsWith("/me") ? "Microsoft refused: your account may not be allowed to create Teams meetings." : "Microsoft refused: the app needs the OnlineMeetings.ReadWrite.All permission and an application access policy for this person. Or connect your own Microsoft account in Keys & connections.");
      if (!r.ok || !j.joinWebUrl) return failed(`Microsoft couldn't create the Teams meeting for ${ctx.email}. Try again.`);
      return { ok: true, joinUrl: j.joinWebUrl, platformMeetingId: j.id ?? "" };
    } catch {
      return failed("Microsoft couldn't be reached. Try again.");
    }
  },
  async updateLink(ctx, ref, m, f = fetch) {
    if (!ref.platformMeetingId) return { ok: true };
    const g = await graphFor(ctx, f);
    if (!g.ok) return { ok: false, message: g.reason === "needs_key" ? "Microsoft Teams isn't set up, so the Teams meeting wasn't updated." : g.message };
    try {
      const r = await f(`${g.base}/onlineMeetings/${encodeURIComponent(ref.platformMeetingId)}`, { method: "PATCH", headers: { authorization: `Bearer ${g.token}`, "content-type": "application/json" }, body: JSON.stringify({ subject: m.title, startDateTime: m.startsAt.toISOString(), endDateTime: m.endsAt.toISOString() }), signal: AbortSignal.timeout(20_000) });
      return r.ok ? { ok: true } : { ok: false, message: "Microsoft didn't accept the change. The meeting changed here but not there." };
    } catch {
      return unreachable("Microsoft");
    }
  },
  // ponytail: Graph has no delete for online meetings made this way; the link simply stops being used.
  cancelLink: async () => ({ ok: true }),
};

export const PLATFORMS: Record<PlatformId, MeetingPlatform> = { jitsi, google_meet: google, zoom, teams };

/** What each platform offers this person right now: no secrets. Drives the New meeting dropdown. */
export async function platformStates(ctx: PlatformCtx) {
  return Promise.all((Object.values(PLATFORMS)).map(async (p) => ({ id: p.id, label: p.label, ...(await p.availability(ctx)) })));
}
