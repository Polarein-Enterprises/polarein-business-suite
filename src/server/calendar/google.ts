/*
 * 7.4 Google Calendar calls. One wrapper, `calendarFetch`, sits on the person's Google connection from 7.3
 * (`googleAccessToken` in ../meetings/platforms.ts: refresh, invalid_grant marks the connection expired) and adds:
 * - retry with backoff on 429, 5xx and network errors: 10 s, 30 s, 2 min, 10 min, five tries in all, then GoogleUnavailable;
 * - a 401 from Google marks the connection as needing a reconnect (status "expired", the same state 7.3 uses) and throws GoogleReconnect.
 * Every other status (404, 409, 410, 412 ...) comes back as a Response for the caller to read. `fetch`, `sleep` and the two
 * connection helpers are injectable so tests never touch the network or the clock. No "server-only": the collab process loads this too.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import { googleAccessToken, type PlatformCtx } from "../meetings/platforms";

export const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
export const BACKOFF_MS = [10_000, 30_000, 120_000, 600_000] as const;
export const MAX_TRIES = BACKOFF_MS.length + 1;

/** Google kept answering 429 or 5xx (or the network failed) through every try. */
export class GoogleUnavailable extends Error {
  readonly code = "GOOGLE_UNAVAILABLE";
  constructor(message = "Google Calendar is not answering right now. Try again in a few minutes.") {
    super(message);
  }
}
/** The person has no usable Google connection (never connected, expired or revoked): show "Reconnect Google". */
export class GoogleReconnect extends Error {
  readonly code = "GOOGLE_RECONNECT";
  constructor(message = "Reconnect Google to refresh your events.") {
    super(message);
  }
}

export type CalendarFetchDeps = {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  token?: (ctx: PlatformCtx) => ReturnType<typeof googleAccessToken>;
  markReconnect?: (ctx: PlatformCtx) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function markExpired(ctx: PlatformCtx) {
  const { userConnections: uc } = schema;
  await db.update(uc).set({ status: "expired", lastError: "Google no longer accepts this connection.", updatedAt: new Date() }).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "google")));
}

/** `path` is relative to the Calendar API ("/calendars/primary/events") or a full https://www.googleapis.com/ URL. JSON bodies: pass `json`. */
export async function calendarFetch(ctx: PlatformCtx, path: string, init: Omit<RequestInit, "body"> & { json?: unknown; body?: BodyInit } = {}, deps: CalendarFetchDeps = {}): Promise<Response> {
  const f = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const url = path.startsWith("https://") ? path : `${CALENDAR_API}${path}`;
  const { json, ...rest } = init;
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    // The token is read again each try: a refresh may have happened while we waited.
    const t = await (deps.token ?? ((c) => googleAccessToken(c, f)))(ctx);
    if (!t.ok) {
      if (t.reason === "failed") throw new GoogleUnavailable(t.message);
      throw new GoogleReconnect(t.message);
    }
    let res: Response | null = null;
    try {
      res = await f(url, { ...rest, headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(rest.headers as Record<string, string> | undefined), authorization: `Bearer ${t.token}` }, body: json !== undefined ? JSON.stringify(json) : rest.body, signal: rest.signal ?? AbortSignal.timeout(20_000) });
    } catch {
      res = null; // network error or timeout: retry like a 5xx
    }
    if (res?.status === 401) {
      await (deps.markReconnect ?? markExpired)(ctx);
      throw new GoogleReconnect();
    }
    if (res && res.status !== 429 && res.status < 500) return res;
    if (attempt < BACKOFF_MS.length) await sleep(BACKOFF_MS[attempt]);
  }
  throw new GoogleUnavailable();
}
