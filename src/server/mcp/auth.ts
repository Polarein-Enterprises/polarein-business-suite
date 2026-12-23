/*
 * 7.7 SN-12: the gate of /mcp. Bearer only. The access token is looked up by its SHA-256 hash and must belong to an active grant that
 * hasn't expired. The connector switch, the person's membership and their role are checked live on every call. The actor is the person
 * narrowed to the Member view (Q13). Refusals carry WWW-Authenticate with the protected-resource metadata address, as the MCP spec asks.
 */
import { and, eq, sql } from "drizzle-orm";
import { hashToken, MCP_TOKEN_PREFIX, parseBearer, safeEqual } from "@/lib/api/token";
import { clientIp } from "@/lib/forms";
import { db, schema } from "../db";
import { actorFor } from "../api/auth";
import { logApiCall } from "../api/call-log";
import { authFailRate } from "../api/rate";
import { hit } from "../rate-limit";
import { getPlatformSettings } from "../platform-settings";
import { oauthOrigin } from "./oauth";
import { asSystem, setWorkspace } from "../db/tenant";
import { closedByDeletion } from "../org-lifecycle";

type Person = typeof schema.users.$inferSelect;
export const CALLS_PER_MINUTE = 60;
export const WRITES_PER_MINUTE = 20;

export type McpAuth =
  | { ok: true; grant: { id: string; workspaceId: string; userId: string; label: string | null }; actor: Person; write: boolean; ip: string | null }
  | { ok: false; status: 401 | 429; headers: Record<string, string>; message: string };

const minute = () => new Date(Math.floor(Date.now() / 60_000) * 60_000);

export async function authenticateMcpRequest(request: Request): Promise<McpAuth> {
  const started = Date.now();
  const ip = clientIp(request.headers);
  const origin = oauthOrigin(request.headers.get("host"));
  const challenge = origin ? `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` : "Bearer";
  const refuse = async (message: string, why: string, row?: { id: string; workspaceId: string; userId: string }): Promise<McpAuth> => {
    if (row) await logApiCall({ workspaceId: row.workspaceId, source: "mcp", grantId: row.id, userId: row.userId, method: "POST", path: "/mcp", statusCode: 401, errorCode: why, durationMs: Date.now() - started, ip });
    // Failed attempts count per address, as /api/v1 does; only failures count, so a working connector is never slowed by them.
    const rl = await authFailRate(ip);
    if (rl.limited) return { ok: false, status: 429, message: "Too many failed attempts. Try again shortly.", headers: { "Retry-After": String(rl.retryAfter), "Cache-Control": "no-store" } };
    return { ok: false, status: 401, message, headers: { "WWW-Authenticate": challenge, "Cache-Control": "no-store" } };
  };

  const secret = parseBearer(request.headers.get("authorization"), MCP_TOKEN_PREFIX);
  if (!secret) return refuse("Sign in to connect.", "UNAUTHENTICATED");
  const hash = hashToken(secret);
  const [g] = await asSystem(() => db.select().from(schema.mcpGrants).where(eq(schema.mcpGrants.accessHash, hash)).limit(1)); // whose token is it?
  if (!g || !g.accessHash || !safeEqual(g.accessHash, hash)) return refuse("Sign in to connect.", "UNAUTHENTICATED");
  setWorkspace(g.workspaceId);
  const ref = { id: g.id, workspaceId: g.workspaceId, userId: g.userId };
  if (g.status !== "active") return refuse("This connection was removed. Connect again.", "REVOKED", ref);
  if (!g.accessExpiresAt || g.accessExpiresAt.getTime() <= Date.now()) return refuse("The access token expired.", "EXPIRED", ref);
  const settings = await getPlatformSettings(g.workspaceId);
  if (!settings.mcpEnabled) return refuse("The connector is switched off.", "MCP_OFF", ref);
  const [user] = await db.select().from(schema.users).where(and(eq(schema.users.id, g.userId), eq(schema.users.workspaceId, g.workspaceId))).limit(1);
  if (!user || !user.active || user.removedAt || user.role === "guest") return refuse("This person can't use the connector.", "USER_GONE", ref);
  if (await closedByDeletion(user.workspaceId, user.role)) return refuse("This organisation is being deleted.", "ORG_DELETED", ref);

  if ((await hit(`mcp-grant:${g.id}`, minute())) > CALLS_PER_MINUTE) {
    await logApiCall({ workspaceId: g.workspaceId, source: "mcp", grantId: g.id, userId: user.id, method: "POST", path: "/mcp", statusCode: 429, errorCode: "RATE_LIMITED", durationMs: Date.now() - started, ip });
    return { ok: false, status: 429, message: "Too many requests. Slow down.", headers: { "Retry-After": "60", "Cache-Control": "no-store" } };
  }
  // last_used_at and use_count move at most once a minute (the call log has every call).
  await db
    .update(schema.mcpGrants)
    .set({ lastUsedAt: new Date(), useCount: sql`${schema.mcpGrants.useCount} + 1` })
    .where(and(eq(schema.mcpGrants.id, g.id), sql`(${schema.mcpGrants.lastUsedAt} is null or ${schema.mcpGrants.lastUsedAt} < now() - interval '1 minute')`));

  return { ok: true, ip, actor: actorFor(user), write: g.scopes.includes("write") && settings.mcpAllowWrite, grant: { ...ref, label: g.label } };
}
