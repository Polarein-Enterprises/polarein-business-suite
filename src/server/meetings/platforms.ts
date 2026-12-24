/*
 * 7.3 phase B: video-meeting platforms. Each adapter turns a meeting into a join link and returns a LinkResult; it never
 * throws to the UI (provider errors become plain-language messages) and never invents a link. Jitsi needs nothing;
 * Google Meet needs the admin's OAuth client plus the person's own Google connection; Zoom and Teams use the
 * organisation's server-to-server app. `f` is injectable so tests run against a stub, never a real provider.
 */
import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { jitsiUrl, PLATFORM_LABEL, type PlatformId } from "../../lib/integrations";
import { db, schema } from "../db";
import { ENDPOINTS, getCredential, isEnabled, msToken, zoomToken } from "../integrations";
import { CONNECT_SCOPES, GMAIL_SEND_SCOPE, MEET_SPACE_SCOPE } from "../../lib/google-scopes";
import { markConnectionBroken } from "../google/connection";
import { open, seal } from "../secret-box";
import { buildInviteRaw, type Invite } from "./invite";
import { translator } from "../../i18n/translator";
import { workspaceLanguage } from "../recipient-words";

type Fetch = typeof fetch;
export type PlatformCtx = { workspaceId: string; userId: string; email: string };
export type LinkInput = { title: string; startsAt: Date; endsAt: Date; timeZone: string; attendeeEmails: string[]; /** Started now (not planned): Google Meet then makes a bare space instead of a calendar event. */ instant?: boolean; /** Hold people in a lobby until the host lets them in (Zoom, Teams, Webex). */ waitingRoom?: boolean; /** Google Meet: email the attendees the invitation from the organiser's own Gmail (Calendar itself always uses sendUpdates=none). */ notify?: boolean; /** The meeting's page in PBS, for the invitation email. */ pbsUrl?: string | null; agenda?: string | null; /** For "Other link": the pasted https link. */ customUrl?: string | null };
export type LinkResult =
  | { ok: true; joinUrl: string; platformMeetingId: string; externalEventId?: string; externalCalendarId?: string; /** The link is made but something after it failed (the invitation email). */ warning?: string }
  | { ok: false; reason: "needs_key" | "needs_connection" | "failed"; message: string };
export type Availability = { state: "ready" | "needs_key" | "needs_connection"; hint: string };

const KEYS = "Add your {p} key in Settings ▸ Keys & connections";
const needKey = (p: string) => ({ ok: false as const, reason: "needs_key" as const, message: KEYS.replace("{p}", p) });
const failed = (message: string): LinkResult => ({ ok: false, reason: "failed", message });
const { userConnections: uc } = schema;

/* Google: the person's connection ------------------------------------------------------------------------------ */

export { MEET_SPACE_SCOPE, CALENDAR_SCOPE, GMAIL_SEND_SCOPE } from "../../lib/google-scopes";
export const GOOGLE_SCOPES = CONNECT_SCOPES;
export const RECONNECT_GOOGLE = "Reconnect Google to send invitations from your email";
const connection = async (ctx: PlatformCtx) => (await db.select().from(uc).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "google"))))[0] ?? null;

/** A valid access token for the person, refreshed when it is about to expire; marks the connection expired on invalid_grant. */
export async function googleAccessToken(ctx: PlatformCtx, f: Fetch = fetch): Promise<{ ok: true; token: string } | { ok: false; reason: "needs_key" | "needs_connection" | "failed"; message: string }> {
  const cred = await getCredential(ctx.workspaceId, "google");
  if (!cred) return needKey("Google OAuth client");
  const c = await connection(ctx);
  if (!c || c.status !== "connected" || !c.refreshSealed) return { ok: false, reason: "needs_connection", message: c ? "Your Google connection expired. Connect Google again." : "Connect your Google account to create Meet links." };
  try {
    if (c.accessSealed && c.expiresAt && c.expiresAt.getTime() - Date.now() > 60_000) return { ok: true, token: open(c.accessSealed) };
    // One refresh at a time per connection: the lock is held only across the reload, the one refresh call (15 s cap) and the save,
    // so two requests with an expired token cause one call to Google. Other people's refreshes are not blocked.
    const out = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`google-refresh:${c.id}`}))`);
      const [cur] = await tx.select().from(uc).where(eq(uc.id, c.id));
      if (!cur || cur.status !== "connected" || !cur.refreshSealed) return { kind: "gone" as const };
      if (cur.accessSealed && cur.expiresAt && cur.expiresAt.getTime() - Date.now() > 60_000) return { kind: "token" as const, token: open(cur.accessSealed) }; // someone refreshed while we waited
      const r = await f(ENDPOINTS.googleToken, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: open(cur.refreshSealed), client_id: cred.values.clientId, client_secret: cred.values.clientSecret }).toString(), signal: AbortSignal.timeout(15_000) });
      const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
      if (!r.ok || !j.access_token) return { kind: j.error === "invalid_grant" ? ("invalid" as const) : ("failed" as const) };
      await tx.update(uc).set({ accessSealed: seal(j.access_token), expiresAt: new Date(Date.now() + (j.expires_in ?? 3600) * 1000), lastUsedAt: new Date(), updatedAt: new Date() }).where(eq(uc.id, c.id));
      return { kind: "token" as const, token: j.access_token };
    });
    if (out.kind === "token") return { ok: true, token: out.token };
    if (out.kind === "invalid") {
      await markConnectionBroken({ connectionId: c.id }, "invalid_grant");
      return { ok: false, reason: "needs_connection", message: "Your Google connection expired. Connect Google again." };
    }
    if (out.kind === "gone") return { ok: false, reason: "needs_connection", message: "Your Google connection expired. Connect Google again." };
    return { ok: false, reason: "failed", message: "Google didn't accept the request to refresh your connection. Try again, or connect Google again." };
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
type GEvent = { id?: string; iCalUID?: string; sequence?: number; hangoutLink?: string; conferenceData?: { conferenceId?: string; entryPoints?: { entryPointType?: string; uri?: string }[]; createRequest?: { status?: { statusCode?: string } } } };
const meetUrl = (e: GEvent) => e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;

/* Adapters ------------------------------------------------------------------------------------------------------ */

/** The provider-side ids stored on the meeting, needed to change or cancel what createLink made. */
export type EventRef = { externalEventId: string | null; platformMeetingId: string | null; /** The meeting sends invitation emails (from the organiser's Gmail) for changes and cancellation. */ notify?: boolean };
export type SyncResult = { ok: true } | { ok: false; message: string };
/** What the provider says about the event now: active, deleted/cancelled there, or declined by the organiser. */
export type EventState = { ok: true; state: "active" | "cancelled" | "declined" } | { ok: false; message: string };

export interface MeetingPlatform {
  id: PlatformId;
  label: string;
  availability(ctx: PlatformCtx): Promise<Availability>;
  createLink(ctx: PlatformCtx, m: LinkInput, f?: Fetch): Promise<LinkResult>;
  /** Moves or renames the provider's event (emails attendees only when the meeting has Email invitations on). Missing for platforms with nothing to update. */
  updateLink?(ctx: PlatformCtx, ref: EventRef, m: LinkInput, f?: Fetch): Promise<SyncResult>;
  /** Puts the guest list on the provider's event, silently (no mail from the provider, none from PBS). */
  syncAttendees?(ctx: PlatformCtx, ref: EventRef, emails: string[], f?: Fetch): Promise<SyncResult>;
  cancelLink?(ctx: PlatformCtx, ref: EventRef, f?: Fetch): Promise<SyncResult>;
  /** (Re)sends the invitation email to every attendee from the organiser's own mailbox. */
  sendInvite?(ctx: PlatformCtx, ref: EventRef, m: LinkInput, f?: Fetch): Promise<SyncResult>;
  eventState?(ctx: PlatformCtx, ref: EventRef, f?: Fetch): Promise<EventState>;
}

const GCAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const unreachable = (p: string): { ok: false; message: string } => ({ ok: false, message: `${p} couldn't be reached. The meeting changed here but not there.` });

const b64u = (x: string | Buffer) => Buffer.from(x).toString("base64url");
/** HS256 token for a self-hosted Jitsi with token login: host ({appId}) as issuer, valid until two hours after the meeting. */
export function jitsiJwt(c: { appId: string; appSecret: string }, o: { host: string; room: string; name: string; email: string; expires: Date }): string {
  const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify({ aud: "jitsi", iss: c.appId, sub: o.host, room: o.room, exp: Math.floor(o.expires.getTime() / 1000), context: { user: { name: o.name, email: o.email, moderator: true } } }));
  return `${head}.${body}.${b64u(createHmac("sha256", c.appSecret).update(`${head}.${body}`).digest())}`;
}

const jitsi: MeetingPlatform = {
  id: "jitsi",
  label: PLATFORM_LABEL.jitsi,
  availability: async () => ({ state: "ready", hint: "No keys needed" }),
  async createLink(ctx, m) {
    const v = (await getCredential(ctx.workspaceId, "jitsi"))?.values ?? {};
    const url = jitsiUrl(v.baseUrl);
    const room = url.split("/").pop()!;
    // ponytail: one link, moderator rights for whoever holds it. Per-person tokens need a join page of our own.
    const joinUrl = v.appId && v.appSecret ? `${url}?jwt=${jitsiJwt({ appId: v.appId, appSecret: v.appSecret }, { host: new URL(url).hostname, room, name: ctx.email, email: ctx.email, expires: new Date(m.endsAt.getTime() + 2 * 3600_000) })}` : url;
    return { ok: true, joinUrl, platformMeetingId: room };
  },
};

const other: MeetingPlatform = {
  id: "other",
  label: PLATFORM_LABEL.other,
  availability: async () => ({ state: "ready", hint: "Paste any link" }),
  async createLink(_ctx, m) {
    const u = (m.customUrl ?? "").trim();
    if (!/^https:\/\/[^\s/]+\S*$/.test(u)) return failed("Paste the meeting link (it must start with https://).");
    return { ok: true, joinUrl: u, platformMeetingId: "" };
  },
};

const GMAIL_SEND = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
/** The person's own Gmail as a sender (mail lands in their Sent folder), or null when Google isn't connected with that permission. */
export async function gmailSender(ctx: PlatformCtx, f: Fetch = fetch): Promise<{ from: string; send: (raw: string) => Promise<void> } | null> {
  const c = await connection(ctx);
  if (!c?.scopes.includes(GMAIL_SEND_SCOPE)) return null;
  const t = await googleAccessToken(ctx, f);
  if (!t.ok) return null;
  return {
    from: c.accountEmail ?? ctx.email,
    send: async (raw) => {
      const r = await f(GMAIL_SEND, { method: "POST", headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json" }, body: JSON.stringify({ raw }), signal: AbortSignal.timeout(60_000) });
      if (r.ok) return;
      const why = await r.text().catch(() => "");
      // Google says this when the API was never turned on for the OAuth client's project: connecting again can't help.
      if (r.status === 403 && /SERVICE_DISABLED|accessNotConfigured/.test(why)) throw new Error("The Gmail API is off in PBS's Google Cloud project. Turn it on there, wait a few minutes and send again.");
      throw new Error(r.status === 401 || r.status === 403 ? "Gmail refused to send. Connect Google again." : "Gmail couldn't send this. Try again.");
    },
  };
}

/** Sends one invitation email as the organiser (Gmail users.messages.send on "me"), so it lands in their Sent folder. */
async function sendMail(ctx: PlatformCtx, token: string, i: Omit<Invite, "from">, f: Fetch): Promise<SyncResult> {
  const c = await connection(ctx);
  if (!c?.scopes.includes(GMAIL_SEND_SCOPE)) return { ok: false, message: RECONNECT_GOOGLE };
  if (!i.to.length) return { ok: true };
  try {
    const r = await f(GMAIL_SEND, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ raw: buildInviteRaw({ ...i, from: c.accountEmail ?? ctx.email }, undefined, translator(await workspaceLanguage(db, ctx.workspaceId), "mail.invite")) }), signal: AbortSignal.timeout(20_000) });
    if (r.ok) return { ok: true };
    return { ok: false, message: r.status === 401 || r.status === 403 ? `${RECONNECT_GOOGLE} (Gmail refused to send; check the Gmail API is enabled for the OAuth client).` : "Gmail couldn't send the invitation. Use Send invitation in the meeting menu to try again." };
  } catch {
    return { ok: false, message: "Gmail couldn't be reached, so the invitation wasn't sent. Use Send invitation in the meeting menu to try again." };
  }
}
/** A REQUEST carries Google's own number: a higher one of ours would make guests ignore the next mail that carries Google's. */
const requestOf = (e: GEvent, m: LinkInput): Omit<Invite, "from"> => ({ method: "REQUEST", uid: e.iCalUID ?? "", sequence: e.sequence ?? 0, to: m.attendeeEmails, title: m.title, startsAt: m.startsAt, endsAt: m.endsAt, timeZone: m.timeZone, meetUrl: meetUrl(e), pbsUrl: m.pbsUrl, agenda: m.agenda });

type Held = { email?: string; self?: boolean; organizer?: boolean; resource?: boolean };
/**
 * The guest-list PATCH. When the list changes, Google's sequence goes up too: a guest removed and added again must get a
 * number above the cancellation they received (RFC 5546).
 */
async function guestPatch(url: string, auth: Record<string, string>, emails: string[], f: Fetch) {
  const got = await f(url, { headers: auth, signal: AbortSignal.timeout(15_000) });
  const e = got.ok ? ((await got.json().catch(() => null)) as { sequence?: number; attendees?: Held[] } | null) : null;
  const held = (e?.attendees ?? []).filter((a) => !a.self && !a.organizer && !a.resource).map((a) => a.email!.toLowerCase());
  const same = held.length === emails.length && emails.every((x) => held.includes(x.toLowerCase()));
  return f(`${url}?sendUpdates=none`, { method: "PATCH", headers: auth, body: JSON.stringify({ attendees: emails.map((email) => ({ email })), ...(e && !same ? { sequence: (e.sequence ?? 0) + 1 } : {}) }), signal: AbortSignal.timeout(20_000) });
}

const google: MeetingPlatform = {
  id: "google_meet",
  label: PLATFORM_LABEL.google_meet,
  async availability(ctx) {
    if (!(await getCredential(ctx.workspaceId, "google"))) return { state: "needs_key", hint: "Google isn't set up on the server yet. Ask an admin" };
    const c = await connection(ctx);
    return c?.status === "connected" ? { state: "ready", hint: c.accountEmail ?? "Connected" } : { state: "needs_connection", hint: "Connect your Google account" };
  },
  async createLink(ctx, m, f = fetch) {
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return t;
    const auth = { authorization: `Bearer ${t.token}`, "content-type": "application/json" };
    // Email invitations go out from the organiser's own Gmail: without that permission nothing is created and nobody falls back to Google's notification emails.
    if (m.notify && m.attendeeEmails.length && !(await connection(ctx))?.scopes.includes(GMAIL_SEND_SCOPE)) return { ok: false, reason: "needs_connection", message: RECONNECT_GOOGLE };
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
      // sendUpdates=none always: with Email invitations on, PBS emails the attendees itself from the organiser's Gmail below.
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
      const sent = m.notify && m.attendeeEmails.length ? await sendMail(ctx, t.token, requestOf(e, m), f) : { ok: true as const };
      return { ok: true, joinUrl: url, platformMeetingId: e.conferenceData?.conferenceId ?? e.id, externalEventId: e.id, externalCalendarId: "primary", ...(sent.ok ? {} : { warning: sent.message }) };
    } catch {
      return failed("Google couldn't be reached. Try again.");
    }
  },
  async updateLink(ctx, ref, m, f = fetch) {
    if (!ref.externalEventId) return { ok: true };
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      const body = { summary: m.title, start: { dateTime: m.startsAt.toISOString(), timeZone: m.timeZone }, end: { dateTime: m.endsAt.toISOString(), timeZone: m.timeZone }, ...(m.notify ? { attendees: m.attendeeEmails.map((email) => ({ email })) } : {}) };
      const r = await f(`${GCAL}/${encodeURIComponent(ref.externalEventId)}?sendUpdates=none`, { method: "PATCH", headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
      if (r.status === 404 || r.status === 410) return { ok: false, message: "The Google Calendar event was deleted there, so it wasn't updated." };
      if (!r.ok) return { ok: false, message: "Google Calendar didn't accept the change. The meeting changed here but not there." };
      return m.notify ? await sendMail(ctx, t.token, requestOf((await r.json().catch(() => ({}))) as GEvent, m), f) : { ok: true };
    } catch {
      return unreachable("Google");
    }
  },
  async cancelLink(ctx, ref, f = fetch) {
    if (!ref.externalEventId) return { ok: true };
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      const url = `${GCAL}/${encodeURIComponent(ref.externalEventId)}`;
      const h = { authorization: `Bearer ${t.token}` };
      // Read the event first: the cancellation email needs its iCalUID, time and guests.
      const g = ref.notify ? await f(url, { headers: h, signal: AbortSignal.timeout(15_000) }) : null;
      const e = g?.ok ? ((await g.json().catch(() => null)) as (GEvent & { summary?: string; start?: { dateTime?: string; timeZone?: string }; end?: { dateTime?: string }; attendees?: { email?: string; self?: boolean; organizer?: boolean }[] }) | null) : null;
      const r = await f(`${url}?sendUpdates=none`, { method: "DELETE", headers: h, signal: AbortSignal.timeout(20_000) });
      if (!(r.ok || r.status === 404 || r.status === 410)) return { ok: false, message: "Google Calendar didn't remove the event. Remove it there by hand." };
      const to = (e?.attendees ?? []).filter((a) => a.email && !a.self && !a.organizer).map((a) => a.email!);
      if (!e?.iCalUID || !e.start?.dateTime || !e.end?.dateTime) return { ok: true };
      return await sendMail(ctx, t.token, { method: "CANCEL", uid: e.iCalUID, sequence: (e.sequence ?? 0) + 1, to, title: e.summary ?? "Meeting", startsAt: new Date(e.start.dateTime), endsAt: new Date(e.end.dateTime), timeZone: e.start.timeZone ?? "UTC" }, f);
    } catch {
      return unreachable("Google");
    }
  },
  async syncAttendees(ctx, ref, emails, f = fetch) {
    if (!ref.externalEventId) return { ok: true };
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      const r = await guestPatch(`${GCAL}/${encodeURIComponent(ref.externalEventId)}`, { authorization: `Bearer ${t.token}`, "content-type": "application/json" }, emails, f);
      if (r.status === 404 || r.status === 410) return { ok: false, message: "The Google Calendar event was deleted there, so the guest list wasn't updated." };
      if (!r.ok) return { ok: false, message: "Google Calendar didn't accept the guest list. The meeting changed here but not there." };
      return { ok: true };
    } catch {
      return unreachable("Google");
    }
  },
  async sendInvite(ctx, ref, m, f = fetch) {
    if (!ref.externalEventId) return { ok: false, message: "This meeting has no Google Calendar event to invite people to." };
    if (!(await connection(ctx))?.scopes.includes(GMAIL_SEND_SCOPE)) return { ok: false, message: RECONNECT_GOOGLE };
    const t = await googleAccessToken(ctx, f);
    if (!t.ok) return { ok: false, message: t.message };
    try {
      // Put the guests on the event too (no Google email), so their replies reach the organiser's calendar.
      const r = await guestPatch(`${GCAL}/${encodeURIComponent(ref.externalEventId)}`, { authorization: `Bearer ${t.token}`, "content-type": "application/json" }, m.attendeeEmails, f);
      if (r.status === 404 || r.status === 410) return { ok: false, message: "The Google Calendar event was deleted there, so nothing was sent." };
      if (!r.ok) return { ok: false, message: "Google Calendar didn't accept the guest list. Nothing was sent." };
      return await sendMail(ctx, t.token, requestOf((await r.json().catch(() => ({}))) as GEvent, m), f);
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
  availability: async (ctx) => ((await getCredential(ctx.workspaceId, "zoom")) ? { state: "ready", hint: "Connected by your admin" } : { state: "needs_key", hint: "Zoom isn't set up on the server yet. Ask an admin" }),
  async createLink(ctx, m, f = fetch) {
    const cred = await getCredential(ctx.workspaceId, "zoom");
    if (!cred) return needKey("Zoom");
    const t = await zoomToken(cred.values, f);
    if (!t.ok) return failed(t.message);
    try {
      const r = await f(`https://api.zoom.us/v2/users/${encodeURIComponent(ctx.email)}/meetings`, {
        method: "POST",
        headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json" },
        body: JSON.stringify({ topic: m.title, type: 2, start_time: m.startsAt.toISOString().replace(/\.\d+Z$/, "Z"), duration: Math.max(15, Math.round((m.endsAt.getTime() - m.startsAt.getTime()) / 60_000)), timezone: m.timeZone, ...(m.agenda ? { agenda: m.agenda.slice(0, 2000) } : {}), settings: { join_before_host: !m.waitingRoom, waiting_room: Boolean(m.waitingRoom) } }),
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
        body: JSON.stringify({ subject: m.title, startDateTime: m.startsAt.toISOString(), endDateTime: m.endsAt.toISOString(), ...(m.waitingRoom ? { lobbyBypassSettings: { scope: "organizer", isDialInBypassEnabled: false } } : {}) }),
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

/* Webex: the person's own integration grant (no organisation-level token exists) ----------------------------------- */

export const WEBEX_SCOPES = ["spark:kms", "meeting:schedules_read", "meeting:schedules_write"];
const WEBEX = "https://webexapis.com/v1/meetings";

/** The person's Webex token, refreshed when about to expire; null when not connected (or the grant was revoked: marked expired). */
export async function webexAccessToken(ctx: PlatformCtx, f: Fetch = fetch): Promise<string | null> {
  const cred = await getCredential(ctx.workspaceId, "webex");
  const [c] = await db.select().from(uc).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "webex")));
  if (!cred || !c || c.status !== "connected" || !c.refreshSealed) return null;
  try {
    if (c.accessSealed && c.expiresAt && c.expiresAt.getTime() - Date.now() > 60_000) return open(c.accessSealed);
    const r = await f(ENDPOINTS.webexToken, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: cred.values.clientId, client_secret: cred.values.clientSecret, refresh_token: open(c.refreshSealed) }).toString(), signal: AbortSignal.timeout(15_000) });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
    if (!r.ok || !j.access_token) {
      if (r.status === 400 || r.status === 401) await db.update(uc).set({ status: "expired", lastError: "Webex no longer accepts this connection.", updatedAt: new Date() }).where(eq(uc.id, c.id));
      return null;
    }
    await db.update(uc).set({ accessSealed: seal(j.access_token), ...(j.refresh_token ? { refreshSealed: seal(j.refresh_token) } : {}), expiresAt: new Date(Date.now() + (j.expires_in ?? 3600) * 1000), updatedAt: new Date() }).where(eq(uc.id, c.id));
    return j.access_token;
  } catch {
    return null;
  }
}

const webex: MeetingPlatform = {
  id: "webex",
  label: PLATFORM_LABEL.webex,
  async availability(ctx) {
    if (!(await getCredential(ctx.workspaceId, "webex"))) return { state: "needs_key", hint: "Add your Webex integration in Settings ▸ Keys & connections" };
    const [c] = await db.select().from(uc).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "webex")));
    return c?.status === "connected" ? { state: "ready", hint: c.accountEmail ?? "Connected" } : { state: "needs_connection", hint: "Connect your Webex account" };
  },
  async createLink(ctx, m, f = fetch) {
    if (!(await getCredential(ctx.workspaceId, "webex"))) return needKey("Webex");
    const token = await webexAccessToken(ctx, f);
    if (!token) return { ok: false, reason: "needs_connection", message: "Connect your Webex account to create Webex meetings." };
    try {
      // No invitees: Webex would email them. Attendees are PBS's own list.
      const r = await f(WEBEX, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ title: m.title, start: m.startsAt.toISOString(), end: m.endsAt.toISOString(), timezone: m.timeZone, ...(m.agenda ? { agenda: m.agenda.slice(0, 1300) } : {}), enabledJoinBeforeHost: !m.waitingRoom, sendEmail: false }), signal: AbortSignal.timeout(20_000) });
      const j = (await r.json().catch(() => ({}))) as { id?: string; webLink?: string };
      if (r.status === 401 || r.status === 403) return failed("Webex refused to create the meeting. Connect Webex again, and check the integration has the meeting:schedules_write scope.");
      if (!r.ok || !j.webLink) return failed("Webex couldn't create the meeting. Try again.");
      return { ok: true, joinUrl: j.webLink, platformMeetingId: j.id ?? "" };
    } catch {
      return failed("Webex couldn't be reached. Try again.");
    }
  },
  async updateLink(ctx, ref, m, f = fetch) {
    if (!ref.platformMeetingId) return { ok: true };
    const token = await webexAccessToken(ctx, f);
    if (!token) return { ok: false, message: "Your Webex connection isn't active, so the Webex meeting wasn't updated." };
    try {
      const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const url = `${WEBEX}/${encodeURIComponent(ref.platformMeetingId)}`;
      // Webex's update needs the meeting's password; read it first.
      const g = await f(url, { headers: h, signal: AbortSignal.timeout(15_000) });
      if (g.status === 404) return { ok: false, message: "The Webex meeting was deleted there, so it wasn't updated." };
      const cur = (await g.json().catch(() => ({}))) as { password?: string };
      const r = await f(url, { method: "PUT", headers: h, body: JSON.stringify({ title: m.title, password: cur.password, start: m.startsAt.toISOString(), end: m.endsAt.toISOString(), timezone: m.timeZone, sendEmail: false }), signal: AbortSignal.timeout(20_000) });
      return r.ok ? { ok: true } : { ok: false, message: "Webex didn't accept the change. The meeting changed here but not there." };
    } catch {
      return unreachable("Webex");
    }
  },
  async cancelLink(ctx, ref, f = fetch) {
    if (!ref.platformMeetingId) return { ok: true };
    const token = await webexAccessToken(ctx, f);
    if (!token) return { ok: false, message: "Your Webex connection isn't active, so the Webex meeting wasn't cancelled." };
    try {
      const r = await f(`${WEBEX}/${encodeURIComponent(ref.platformMeetingId)}?sendEmail=false`, { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
      return r.ok || r.status === 404 ? { ok: true } : { ok: false, message: "Webex didn't cancel the meeting. Cancel it in Webex by hand." };
    } catch {
      return unreachable("Webex");
    }
  },
};

export const PLATFORMS: Record<PlatformId, MeetingPlatform> = { jitsi, google_meet: google, zoom, teams, webex, other };

/** The credential row each platform's on/off switch lives on. */
export const CRED_PROVIDER: Record<PlatformId, string> = { jitsi: "jitsi", google_meet: "google", zoom: "zoom", teams: "microsoft", webex: "webex", other: "other" };

/** Throws-free check used before creating a link. */
export const platformEnabled = (workspaceId: string, p: PlatformId) => isEnabled(workspaceId, CRED_PROVIDER[p]);

/** What each enabled platform offers this person right now: no secrets. Drives the New meeting dropdown. */
export async function platformStates(ctx: PlatformCtx) {
  const all = await Promise.all(Object.values(PLATFORMS).map(async (p) => ({ id: p.id, label: p.label, on: await platformEnabled(ctx.workspaceId, p.id), ...(await p.availability(ctx)) })));
  return all.filter((p) => p.on).map(({ on: _on, ...p }) => p);
}
