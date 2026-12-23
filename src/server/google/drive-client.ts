/*
 * 7.5 Drive client: the one door to Google Drive. `driveRequest` runs a Drive API call with the signed-in person's own token
 * (never anyone else's) and adds: the permission check before any call (SCOPE_MISSING names what is off), `supportsAllDrives`,
 * a per-person limit of 10 calls a second, retries after 0.5, 1.5 and 4.5 s plus jitter on 429, 5xx and network errors (not after a lost answer when the call says `lost: "fail"`), and plain
 * typed errors. Google being unreachable fails closed: the caller gets GOOGLE_UNAVAILABLE and shows names only.
 *
 * Two rules the PRD makes the heart of the module (docs/spec/7.5.md, Data model):
 *  1. Drive content is only ever fetched with the viewer's token. There is no token parameter here, only the viewer's ctx.
 *  2. PBS never creates or changes Google sharing. This file has no permissions function, `driveRequest` refuses any path that
 *     mentions `/permissions`, and drive-client.test.ts fails if the words appear anywhere in the source tree.
 * No "server-only": the collab process loads this too.
 */
import { refusalDigest } from "../../lib/refusal";
import { and, eq } from "drizzle-orm";
import { googleCaps } from "../../lib/google-scopes";
import { db, schema } from "../db";
import type { PlatformCtx } from "../meetings/platforms";
import { GoogleReconnect, GoogleUnavailable, googleFetch, type GoogleFetchDeps } from "./fetch";

export const DRIVE_API = "https://www.googleapis.com/drive/v3";
export const DRIVE_BACKOFF_MS = [500, 1500, 4500] as const;
export const DRIVE_RATE_PER_SECOND = 10;

export type DriveErrorCode = "NOT_CONNECTED" | "NEEDS_RECONNECT" | "SCOPE_MISSING" | "GOOGLE_UNAVAILABLE" | "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "CONFLICT" | "LIMIT";
export class DriveError extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
  constructor(readonly code: DriveErrorCode, message: string, /** For SCOPE_MISSING: which permission is off. */ readonly missing?: "view" | "save") {
    super(message);
  }
}
const MESSAGE: Record<string, string> = {
  NOT_CONNECTED: "Connect Google to use Drive.",
  NEEDS_RECONNECT: "Reconnect Google to use Drive.",
  GOOGLE_UNAVAILABLE: "Google is busy. Try again in a moment.",
};

export type DriveDeps = GoogleFetchDeps & {
  /** Scopes of the person's connection (null: never connected, "broken": needs a reconnect); default reads user_connections. */
  scopes?: (ctx: PlatformCtx) => Promise<readonly string[] | null | "broken">;
  /** Called when Google says insufficientPermissions, to re-read the grant; default asks Google's token info. */
  refreshScopes?: (ctx: PlatformCtx) => Promise<void>;
};

/** Ten calls a second per person: a token bucket in memory (one instance, one process). */
const buckets = new Map<string, { tokens: number; at: number }>();
async function takeToken(userId: string, sleep: (ms: number) => Promise<void>, now: () => number = Date.now) {
  for (;;) {
    const t = now();
    const b = buckets.get(userId) ?? { tokens: DRIVE_RATE_PER_SECOND, at: t };
    b.tokens = Math.min(DRIVE_RATE_PER_SECOND, b.tokens + ((t - b.at) / 1000) * DRIVE_RATE_PER_SECOND);
    b.at = t;
    buckets.set(userId, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return;
    }
    await sleep(Math.ceil(((1 - b.tokens) / DRIVE_RATE_PER_SECOND) * 1000));
  }
}
export const resetDriveLimiter = () => buckets.clear();

async function connectionScopes(ctx: PlatformCtx): Promise<readonly string[] | null | "broken"> {
  const uc = schema.userConnections;
  const [c] = await db.select({ scopes: uc.scopes, status: uc.status }).from(uc).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "google")));
  return !c || c.status === "revoked" ? null : c.status === "connected" ? c.scopes : "broken";
}

/** Re-reads what Google says the grant covers and saves it (the PRD's answer to a 403 insufficientPermissions). The token goes in a POST body, never a URL. */
async function reloadScopes(ctx: PlatformCtx, f: typeof fetch, token: (c: PlatformCtx) => Promise<{ ok: boolean; token?: string }>) {
  const t = await token(ctx);
  if (!t.ok || !t.token) return;
  const r = await f("https://oauth2.googleapis.com/tokeninfo", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ access_token: t.token }), signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const j = r?.ok ? ((await r.json().catch(() => null)) as { scope?: string } | null) : null;
  if (j?.scope) await db.update(schema.userConnections).set({ scopes: j.scope.split(" ").filter(Boolean), updatedAt: new Date() }).where(and(eq(schema.userConnections.userId, ctx.userId), eq(schema.userConnections.provider, "google")));
}

/** This person's Google connection when it is working: what Drive may do, and their recent folders. null when none or needing a reconnect. */
export async function connectedDriveCaps(userId: string) {
  const uc = schema.userConnections;
  const [c] = await db.select({ status: uc.status, scopes: uc.scopes, recent: uc.recentFolders }).from(uc).where(and(eq(uc.userId, userId), eq(uc.provider, "google")));
  return c?.status === "connected" ? { caps: googleCaps(c.scopes), recent: c.recent } : null;
}

export type DriveInit = Omit<RequestInit, "body" | "signal"> & { json?: unknown; body?: BodyInit; /** For one try. */ timeoutMs?: number; /** "fail": no second try after a timeout or network error (see googleFetch). */ lost?: "retry" | "fail"; query?: Record<string, string | number | boolean | undefined>; /** Default "view"; "save" for anything that creates or changes a file. */ need?: "view" | "save" };

/** One Drive API call as this person. `path` is relative ("/files/abc") or a full https://www.googleapis.com/ address (upload endpoints). Returns the Response for the caller to read; throws DriveError for the failures every caller handles the same way. */
export async function driveRequest(ctx: PlatformCtx, path: string, init: DriveInit = {}, deps: DriveDeps = {}): Promise<Response> {
  if (/\/permissions\b/i.test(path)) throw new Error("PBS never reads or changes Google sharing."); // rule 2
  const need = init.need ?? "view";
  const scopes = await (deps.scopes ?? connectionScopes)(ctx);
  if (scopes === null) throw new DriveError("NOT_CONNECTED", MESSAGE.NOT_CONNECTED);
  if (scopes === "broken") throw new DriveError("NEEDS_RECONNECT", MESSAGE.NEEDS_RECONNECT);
  const caps = googleCaps(scopes);
  if (need === "save" ? !caps.driveWrite : !caps.driveRead) throw new DriveError("SCOPE_MISSING", need === "save" ? "Saving to Drive is off for your account." : "Viewing Drive is off for your account.", need);
  const f = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const { query, need: _n, ...rest } = init;
  void _n;
  const url = new URL(path.startsWith("https://") ? path : `${DRIVE_API}${path}`);
  url.searchParams.set("supportsAllDrives", "true");
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  await takeToken(ctx.userId, sleep);
  try {
    const res = await googleFetch(ctx, url.toString(), rest, { jitterMs: 250, ...deps }, { backoffMs: DRIVE_BACKOFF_MS, unavailable: () => new DriveError("GOOGLE_UNAVAILABLE", MESSAGE.GOOGLE_UNAVAILABLE), reconnect: () => new DriveError("NEEDS_RECONNECT", MESSAGE.NEEDS_RECONNECT) });
    if (res.status === 403) {
      const body = (await res.clone().json().catch(() => null)) as { error?: { errors?: { reason?: string }[]; status?: string } } | null;
      if (body?.error?.errors?.some((e) => e.reason === "insufficientPermissions")) {
        await (deps.refreshScopes ?? ((c) => reloadScopes(c, f, (x) => (deps.token ?? (async (y) => (await import("../meetings/platforms")).googleAccessToken(y, f)))(x))))(ctx);
        throw new DriveError("SCOPE_MISSING", "Google didn't grant this permission.", need);
      }
    }
    return res;
  } catch (e) {
    if (e instanceof GoogleReconnect) throw new DriveError("NEEDS_RECONNECT", MESSAGE.NEEDS_RECONNECT);
    if (e instanceof GoogleUnavailable) throw new DriveError("GOOGLE_UNAVAILABLE", MESSAGE.GOOGLE_UNAVAILABLE);
    throw e;
  }
}

/** driveRequest and the JSON body, with Google's error answers turned into plain codes. 404 and `notFound` are NOT_FOUND (Google says "not found" for "not shared" too). */
export async function driveJson<T = Record<string, unknown>>(ctx: PlatformCtx, path: string, init: DriveInit = {}, deps: DriveDeps = {}): Promise<{ status: number; body: T }> {
  const res = await driveRequest(ctx, path, init, deps);
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}
/** Maps a non-2xx Drive answer to the typed error callers throw. */
export function driveFailure(status: number, body: unknown): DriveError {
  const reason = (body as { error?: { errors?: { reason?: string }[] } })?.error?.errors?.[0]?.reason ?? "";
  if (status === 404) return new DriveError("NOT_FOUND", "That item isn't available.");
  if (status === 403 && /storageQuotaExceeded|quota/i.test(reason)) return new DriveError("LIMIT", "Your Google storage is full.");
  if (status === 403 && /rateLimit|userRateLimit/i.test(reason)) return new DriveError("GOOGLE_UNAVAILABLE", MESSAGE.GOOGLE_UNAVAILABLE);
  if (status === 403) return new DriveError("FORBIDDEN", "You can't do that in Drive.");
  if (status === 400) return new DriveError("VALIDATION", "Drive didn't accept that.");
  if (status === 412 || status === 409) return new DriveError("CONFLICT", "That changed in Drive. Try again.");
  return new DriveError("GOOGLE_UNAVAILABLE", MESSAGE.GOOGLE_UNAVAILABLE);
}
