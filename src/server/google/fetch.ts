/*
 * The one retry-and-token loop behind every Google API wrapper (7.4 `calendarFetch`, 7.5 `driveRequest`). It gets a token from
 * the person's connection (`googleAccessToken`: refresh under a lock, invalid_grant marks it), retries on 429, 5xx and network
 * errors with the caller's back-off (a call can opt out for a lost answer with `lost: "fail"`), and turns a 401 into "reconnect" (the connection is marked, nothing is wiped). Every other
 * status comes back as a Response for the caller to read. `fetch`, `sleep`, the token and the mark are injectable so tests never
 * touch the network or the clock. No "server-only": the collab process loads this too.
 */
import { googleAccessToken, type PlatformCtx } from "../meetings/platforms";
import { markConnectionBroken } from "./connection";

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

export type GoogleFetchDeps = {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  token?: (ctx: PlatformCtx) => ReturnType<typeof googleAccessToken>;
  markReconnect?: (ctx: PlatformCtx) => Promise<void>;
  /** Added to every pause (0 to this many ms), so retries from many people don't line up. Default 0. */
  jitterMs?: number;
};
export type GoogleFetchConfig = { backoffMs: readonly number[]; unavailable: (why?: string) => Error; reconnect: (why?: string) => Error };

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const markExpired = (ctx: PlatformCtx) => markConnectionBroken({ userId: ctx.userId }, "unauthorized");

/** The bearer token goes only to Google's own API and content hosts, never to an address Google (or anyone) sent us. */
export function isGoogleHost(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && /\.(googleapis|googleusercontent)\.com$/.test(u.hostname);
  } catch {
    return false;
  }
}

/** `url` is a full https://www.googleapis.com/ address. JSON bodies: pass `json`. */
export async function googleFetch(ctx: PlatformCtx, url: string, init: Omit<RequestInit, "body" | "signal"> & { json?: unknown; body?: BodyInit; /** For one try, not for all of them. Default 20 s. */ timeoutMs?: number; /** What to do when a try gets no answer (timeout, network error). "fail": throw `unavailable` at once, for calls whose caller must first ask Google what arrived (an upload chunk, a create). 429 and 5xx are answers and are still retried. Default "retry". */ lost?: "retry" | "fail" }, deps: GoogleFetchDeps, cfg: GoogleFetchConfig): Promise<Response> {
  if (!isGoogleHost(url)) throw new Error("Google tokens are only sent to Google's own hosts.");
  const f = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const tries = cfg.backoffMs.length + 1;
  const { json, timeoutMs = 20_000, lost = "retry", ...rest } = init;
  for (let attempt = 0; attempt < tries; attempt++) {
    // The token is read again each try: a refresh may have happened while we waited.
    const t = await (deps.token ?? ((c) => googleAccessToken(c, f)))(ctx);
    if (!t.ok) {
      if (t.reason === "failed") throw cfg.unavailable(t.message);
      throw cfg.reconnect(t.message);
    }
    let res: Response | null = null;
    try {
      res = await f(url, { ...rest, headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(rest.headers as Record<string, string> | undefined), authorization: `Bearer ${t.token}` }, body: json !== undefined ? JSON.stringify(json) : rest.body, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      res = null; // network error or timeout: retry like a 5xx
    }
    // Sending the same request again blindly could do the work twice (or waste a slow chunk): the caller decides.
    if (!res && lost === "fail") throw cfg.unavailable();
    if (res?.status === 401) {
      await (deps.markReconnect ?? markExpired)(ctx);
      throw cfg.reconnect();
    }
    if (res && res.status !== 429 && res.status < 500) return res;
    if (attempt < cfg.backoffMs.length) await sleep(cfg.backoffMs[attempt] + (deps.jitterMs ? Math.floor(Math.random() * deps.jitterMs) : 0));
  }
  throw cfg.unavailable();
}
