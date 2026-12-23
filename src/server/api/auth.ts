/*
 * 7.7 SN-10/11: the gate of /api/v1. Bearer only (no cookie, no query string). Unknown, revoked, paused, expired tokens and "API off"
 * all get the same 401 body. The owner is checked live on every request, so a removed, deactivated or guest owner stops the token at
 * once (and the token is marked paused). The actor is the owner narrowed to the Member view of hidden fields (Q13).
 */
import { and, eq, sql } from "drizzle-orm";
import { apiError, unauthenticated, type ApiErrorBody } from "@/lib/api/errors";
import { hashToken, parseBearer, safeEqual } from "@/lib/api/token";
import type { TokenScope } from "@/lib/api/scopes";
import { clientIp } from "@/lib/forms";
import { canManageOrg } from "@/lib/org";
import { writeAudit } from "../audit";
import { db, schema } from "../db";
import { getPlatformSettings } from "../platform-settings";
import type { CurrentUser } from "../session";
import { logApiCall } from "./call-log";
import { authFailRate, tokenRate } from "./rate";
import { asSystem, setWorkspace } from "../db/tenant";
import { closedByDeletion } from "../org-lifecycle";

const { apiTokens, apiTokenScopes, users } = schema;

export type AuthedToken = { id: string; workspaceId: string; name: string; mode: "read" | "write"; ownerId: string; rateLimitPerMin: number; scopes: TokenScope[] };
export type ApiAuth =
  | { ok: true; token: AuthedToken; actor: CurrentUser; ip: string | null }
  | { ok: false; status: number; body: ApiErrorBody; headers: Record<string, string> };

/** The owner as the API sees them: owners and admins run as Member, so a token never reads what members can't (Q13) and never gets admin-only actions. */
export const actorFor = (owner: CurrentUser): CurrentUser => (canManageOrg(owner.role) ? { ...owner, role: "member" } : owner);

const NO_STORE = { "Cache-Control": "no-store" };

export async function authenticateApiRequest(request: Request): Promise<ApiAuth> {
  const started = Date.now();
  const ip = clientIp(request.headers);
  const refuse = async (row?: { id: string; workspaceId: string }, why = "UNAUTHENTICATED"): Promise<ApiAuth> => {
    const rl = await authFailRate(ip);
    if (row) await logApiCall({ workspaceId: row.workspaceId, tokenId: row.id, method: request.method, path: new URL(request.url).pathname, statusCode: 401, errorCode: why, durationMs: Date.now() - started, ip });
    if (rl.limited) {
      const e = apiError("RATE_LIMITED", "Too many failed attempts. Try again shortly.");
      return { ok: false, ...e, headers: { ...NO_STORE, "Retry-After": String(rl.retryAfter) } };
    }
    return { ok: false, ...unauthenticated(), headers: NO_STORE };
  };

  const secret = parseBearer(request.headers.get("authorization"));
  if (!secret) return refuse();
  const hash = hashToken(secret);
  const [row] = await asSystem(() => db.select().from(apiTokens).where(eq(apiTokens.tokenHash, hash)).limit(1)); // whose token is it?
  if (!row || !safeEqual(row.tokenHash, hash)) return refuse();
  setWorkspace(row.workspaceId);
  const ref = { id: row.id, workspaceId: row.workspaceId };

  if (row.status !== "active") return refuse(ref, row.status.toUpperCase());
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return refuse(ref, "EXPIRED");
  if (!(await getPlatformSettings(row.workspaceId)).apiEnabled) return refuse(ref, "API_OFF");

  const [owner] = await db.select().from(users).where(and(eq(users.id, row.ownerId), eq(users.workspaceId, row.workspaceId))).limit(1);
  if (!owner || !owner.active || owner.removedAt || owner.role === "guest") {
    await pauseToken(row.id, row.workspaceId, row.name, "The owner is no longer an active member.");
    return refuse(ref, "OWNER_GONE");
  }
  // Not paused: cancelling the deletion brings the token back.
  if (await closedByDeletion(row.workspaceId, owner.role)) return refuse(ref, "ORG_DELETED");

  const rate = await tokenRate(row.id, row.rateLimitPerMin);
  if (rate.limited) {
    const e = apiError("RATE_LIMITED", "Too many requests. Slow down.");
    await logApiCall({ workspaceId: row.workspaceId, tokenId: row.id, userId: owner.id, method: request.method, path: new URL(request.url).pathname, statusCode: e.status, errorCode: "RATE_LIMITED", durationMs: Date.now() - started, ip });
    return { ok: false, ...e, headers: { ...NO_STORE, "Retry-After": String(rate.retryAfter) } };
  }

  // last_used_* and use_count move at most once a minute (use_count is therefore approximate; the call log has every call).
  await db
    .update(apiTokens)
    .set({ lastUsedAt: new Date(), lastUsedIp: ip, useCount: sql`${apiTokens.useCount} + 1` })
    .where(and(eq(apiTokens.id, row.id), sql`(${apiTokens.lastUsedAt} is null or ${apiTokens.lastUsedAt} < now() - interval '1 minute')`));

  const scopes = (await db.select().from(apiTokenScopes).where(eq(apiTokenScopes.tokenId, row.id))).flatMap((s): TokenScope[] =>
    s.scopeType === "table" && s.tableId ? [{ type: "table", id: s.tableId }] : s.scopeType === "teamspace" && s.teamspaceId ? [{ type: "teamspace", id: s.teamspaceId }] : [],
  );
  return { ok: true, ip, actor: actorFor(owner), token: { id: row.id, workspaceId: row.workspaceId, name: row.name, mode: row.mode, ownerId: owner.id, rateLimitPerMin: row.rateLimitPerMin, scopes } };
}

/** Marks an active token paused (once) and writes the admin-log line. */
export async function pauseToken(id: string, workspaceId: string, name: string, reason: string): Promise<void> {
  await db.transaction(async (tx) => {
    const r = await tx.update(apiTokens).set({ status: "paused", pauseReason: reason, updatedAt: new Date() }).where(and(eq(apiTokens.id, id), eq(apiTokens.status, "active"))).returning({ id: apiTokens.id });
    if (r.length) await writeAudit(tx, { workspaceId, actorId: null, actorLabel: "PBS", action: "api_token.paused", targetType: "api_token", targetId: id, targetLabel: name, detail: { reason } });
  });
}
