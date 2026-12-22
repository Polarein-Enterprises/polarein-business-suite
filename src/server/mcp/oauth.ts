/*
 * 7.7 SN-12: the OAuth 2.1 server behind the Claude connector. Authorization code with PKCE S256, one-time 60 s codes,
 * 1-hour access tokens, 30-day rotating refresh tokens. A reused code or a reused refresh token revokes the grant.
 * Every secret is stored as a SHA-256 hash and compared in constant time. This file never reads cookies or the session:
 * the authorize page hands it the signed-in person (platform-gate.test.ts rule 3).
 */
import "server-only";
import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { isClient } from "@/lib/access";
import { generateToken, hashToken, MCP_TOKEN_PREFIX, safeEqual } from "@/lib/api/token";
import { redirectMatches } from "@/lib/mcp/redirect";
import { verifyPkce } from "@/lib/mcp/pkce";
import { resolveAppOrigin } from "@/lib/app-url";
import { writeAudit } from "../audit";
import { db, schema } from "../db";
import { hit } from "../rate-limit";
import { getPlatformSettings } from "../platform-settings";
type CurrentUser = typeof schema.users.$inferSelect; // the session type, without importing the session (platform-gate rule 3)
import { revokeGrant } from "./grants";
import { asSystem, setWorkspace } from "../db/tenant";

export const CODE_TTL_MS = 60_000;
export const ACCESS_TTL_S = 3600;
export const REFRESH_TTL_S = 30 * 86_400;
/** However often it is refreshed, a grant ends this long after the person signed in; then they connect again. */
export const GRANT_MAX_TTL_S = 180 * 86_400;
export const TOKEN_PER_MINUTE = 60;
/** Failed exchanges per minute: per client and address (TOKEN_PER_MINUTE) and per address (below); ten times as many when no address is known. */
export const TOKEN_FAIL_PER_MINUTE = 30;

export const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" } as const;
/** The protocol endpoints carry no cookies, so any origin may call them. */
export const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" } as const;

/** APP_URL, never the Host header (only a local dev server without APP_URL may fall back to its own host). */
export const oauthOrigin = (host?: string | null) => resolveAppOrigin(host);
export const mcpResource = (origin: string) => `${origin}/mcp`;

export function authServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["read", "write"],
    authorization_response_iss_parameter_supported: true,
  };
}
export const resourceMetadata = (origin: string) => ({ resource: mcpResource(origin), authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: ["read", "write"] });

export const getClient = async (clientId: string) => {
  if (!clientId || clientId.length > 200) return null;
  const [c] = await db.select().from(schema.mcpOauthClients).where(and(eq(schema.mcpOauthClients.clientId, clientId), isNull(schema.mcpOauthClients.deletedAt))).limit(1);
  return c ?? null;
};

type Person = Pick<CurrentUser, "id" | "name" | "role" | "workspaceId" | "clientCompanyId" | "active">;

/** Why a person can't connect an app right now, or null. Checked at consent, at decision and at every token call. */
async function refusal(workspaceId: string, p: { role: CurrentUser["role"]; active?: boolean }): Promise<"guest" | "off" | "inactive" | null> {
  if (isClient(p)) return "guest";
  if (p.active === false) return "inactive";
  return (await getPlatformSettings(workspaceId)).mcpEnabled ? null : "off";
}

export type ConsentStart = { ok: true; consentId: string; clientName: string; redirectHost: string; allowWrite: boolean } | { ok: false; reason: "guest" | "off" | "inactive" | "client" };

/** Step 1 of the page: a one-time consent row bound to this person. The row id is the CSRF token of the form. */
export async function beginConsent(user: Person, p: { clientId: string; redirectUri: string; codeChallenge: string; state: string | null; resource: string }): Promise<ConsentStart> {
  const no = await refusal(user.workspaceId, user);
  if (no) return { ok: false, reason: no };
  const client = await getClient(p.clientId);
  if (!client || !redirectMatches(client.redirectUris, p.redirectUri)) return { ok: false, reason: "client" };
  const [row] = await db
    .insert(schema.oauthConsents)
    .values({ workspaceId: user.workspaceId, userId: user.id, clientId: client.clientId, redirectUri: p.redirectUri, codeChallenge: p.codeChallenge, state: p.state, resource: p.resource })
    .returning({ id: schema.oauthConsents.id });
  return { ok: true, consentId: row.id, clientName: client.clientName, redirectHost: new URL(p.redirectUri).host, allowWrite: (await getPlatformSettings(user.workspaceId)).mcpAllowWrite };
}

function back(redirectUri: string, params: Record<string, string | null>, iss: string | null) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null) u.searchParams.set(k, v);
  if (iss) u.searchParams.set("iss", iss);
  return u.toString();
}

export type ConsentDecision = { ok: true; redirectTo: string } | { ok: false; reason: "consent" | "guest" | "off" | "inactive" | "client" };

/** Step 2: the person pressed Allow or Cancel. Single use, same person only, within 10 minutes. */
export async function decideConsent(user: Person, d: { consentId: string; approve: boolean; write: boolean }, origin: string | null): Promise<ConsentDecision> {
  const c = schema.oauthConsents;
  const [row] = await db
    .update(c)
    .set({ usedAt: new Date() })
    .where(and(eq(c.id, d.consentId), eq(c.userId, user.id), eq(c.workspaceId, user.workspaceId), isNull(c.usedAt), gt(c.expiresAt, new Date())))
    .returning();
  if (!row) return { ok: false, reason: "consent" };
  const client = await getClient(row.clientId);
  if (!client || !redirectMatches(client.redirectUris, row.redirectUri)) return { ok: false, reason: "client" };
  if (!d.approve) return { ok: true, redirectTo: back(row.redirectUri, { error: "access_denied", state: row.state }, origin) };
  const no = await refusal(user.workspaceId, user);
  if (no) return { ok: false, reason: no };
  const settings = await getPlatformSettings(user.workspaceId);
  const scopes: ("read" | "write")[] = d.write && settings.mcpAllowWrite ? ["read", "write"] : ["read"];
  const code = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    const [g] = await tx
      .insert(schema.mcpGrants)
      .values({ workspaceId: user.workspaceId, userId: user.id, clientId: row.clientId, scopes, resource: row.resource, status: "pending", codeHash: hashToken(code), codeChallenge: row.codeChallenge, redirectUri: row.redirectUri, codeExpiresAt: new Date(Date.now() + CODE_TTL_MS), label: client.clientName })
      .returning({ id: schema.mcpGrants.id });
    await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "mcp.grant.create", targetType: "mcp_grant", targetId: g.id, targetLabel: client.clientName, detail: { scopes } });
  });
  await db.update(schema.mcpOauthClients).set({ lastUsedAt: new Date() }).where(eq(schema.mcpOauthClients.clientId, client.clientId));
  return { ok: true, redirectTo: back(row.redirectUri, { code, state: row.state }, origin) };
}

/* ---- token endpoint ---- */

export type TokenResult = { status: number; body: Record<string, unknown> };
const fail = (error: string, status = 400, error_description?: string): TokenResult => ({ status, body: error_description ? { error, error_description } : { error } });
const str = (v: unknown, max = 2000) => (typeof v === "string" && v.length <= max ? v : null);

async function revokeFor(g: typeof schema.mcpGrants.$inferSelect, reason: "token_reuse" | "mcp_disabled" | "user_removed") {
  await db.transaction((tx) => revokeGrant(tx, g, { id: null }, reason));
}

/** The person behind a grant must still be an active non-guest in an organisation with the connector on. */
async function stillAllowed(g: typeof schema.mcpGrants.$inferSelect): Promise<TokenResult | null> {
  const [u] = await db.select({ role: schema.users.role, active: schema.users.active }).from(schema.users).where(and(eq(schema.users.id, g.userId), eq(schema.users.workspaceId, g.workspaceId))).limit(1);
  const no = u ? await refusal(g.workspaceId, u) : "inactive";
  if (!no) return null;
  await revokeFor(g, no === "off" ? "mcp_disabled" : "user_removed");
  return fail("invalid_grant", 400, "This connection is no longer allowed.");
}

async function issue(g: typeof schema.mcpGrants.$inferSelect, from: { status: "pending" | "active"; refreshHash?: string | null }): Promise<TokenResult> {
  const settings = await getPlatformSettings(g.workspaceId);
  const scopes = g.scopes.filter((s) => s === "read" || settings.mcpAllowWrite);
  const access = generateToken(MCP_TOKEN_PREFIX), refresh = generateToken(MCP_TOKEN_PREFIX);
  const now = Date.now();
  const end = g.createdAt.getTime() + GRANT_MAX_TTL_S * 1000;
  if (now >= end) return fail("invalid_grant");
  const expiresIn = Math.ceil(Math.min(ACCESS_TTL_S, (end - now) / 1000));
  const t = schema.mcpGrants;
  const where = from.status === "pending" ? and(eq(t.id, g.id), eq(t.status, "pending")) : and(eq(t.id, g.id), eq(t.status, "active"), eq(t.refreshHash, from.refreshHash!));
  const rows = await db
    .update(t)
    .set({
      status: "active",
      scopes,
      codeExpiresAt: null,
      accessHash: access.hash,
      accessExpiresAt: new Date(now + expiresIn * 1000),
      refreshHash: refresh.hash,
      refreshExpiresAt: new Date(Math.min(now + REFRESH_TTL_S * 1000, end)),
      prevRefreshHash: from.status === "active" ? from.refreshHash! : null,
      updatedAt: new Date(),
    })
    .where(where)
    .returning({ id: t.id });
  // Lost the race: another call already used this code or refresh token, which is reuse.
  if (!rows.length) {
    await revokeFor(g, "token_reuse");
    return fail("invalid_grant");
  }
  return { status: 200, body: { access_token: access.token, token_type: "Bearer", expires_in: expiresIn, refresh_token: refresh.token, scope: scopes.join(" ") } };
}

export async function exchangeToken(form: URLSearchParams, ip: string | null): Promise<TokenResult> {
  const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const clientId = str(form.get("client_id"), 200);
  const r = await exchange(form, clientId);
  if (r.status === 200) return r;
  // Only failures are counted, so a flood of bad calls can never lock a working connector out. One bucket per client and address (only
  // for a registered client, so random ids make no rows), one per address across clients. With no known address everyone shares them: far larger.
  const roomy = ip ? 1 : 10;
  const known = clientId && r.body.error !== "invalid_client" ? clientId : null;
  if (known && (await hit(`mcp-token:${known}:${ip ?? "-"}`, minute)) > TOKEN_PER_MINUTE * roomy) return fail("temporarily_unavailable", 429);
  if ((await hit(`mcp-token-fail:${ip ?? "-"}`, minute)) > TOKEN_FAIL_PER_MINUTE * roomy * (ip ? 1 : 2)) return fail("temporarily_unavailable", 429);
  return r;
}

async function exchange(form: URLSearchParams, clientId: string | null): Promise<TokenResult> {
  const type = str(form.get("grant_type"), 40);
  if (!clientId) return fail("invalid_request");
  const client = await getClient(clientId);
  if (!client) return fail("invalid_client", 401);
  const t = schema.mcpGrants;

  if (type === "authorization_code") {
    const code = str(form.get("code"), 200), verifier = str(form.get("code_verifier"), 200), redirectUri = str(form.get("redirect_uri"));
    if (!code || !verifier || !redirectUri) return fail("invalid_request");
    const [g] = await asSystem(() => db.select().from(t).where(eq(t.codeHash, hashToken(code))).limit(1)); // whose code is it?
    if (!g || !safeEqual(g.clientId, clientId)) return fail("invalid_grant");
    setWorkspace(g.workspaceId);
    // Prove the caller holds the verifier first: a replayed code with a wrong one is only refused, it never revokes the grant it made.
    if (!g.redirectUri || !safeEqual(g.redirectUri, redirectUri) || !verifyPkce(verifier, g.codeChallenge, "S256")) return fail("invalid_grant");
    if (g.status !== "pending") {
      await revokeFor(g, "token_reuse"); // a code shown twice: the grant it made is dead
      return fail("invalid_grant");
    }
    if (!g.codeExpiresAt || g.codeExpiresAt.getTime() < Date.now()) return fail("invalid_grant");
    const res = str(form.get("resource"));
    if (res && g.resource && !safeEqual(res, g.resource)) return fail("invalid_target");
    return (await stillAllowed(g)) ?? (await issue(g, { status: "pending" }));
  }

  if (type === "refresh_token") {
    const rt = str(form.get("refresh_token"), 200);
    if (!rt) return fail("invalid_request");
    const h = hashToken(rt);
    const [g] = await asSystem(() => db.select().from(t).where(eq(t.refreshHash, h)).limit(1));
    if (!g) {
      const [old] = await asSystem(() => db.select().from(t).where(eq(t.prevRefreshHash, h)).limit(1));
      if (old && safeEqual(old.clientId, clientId)) {
        setWorkspace(old.workspaceId);
        await revokeFor(old, "token_reuse"); // an already-rotated token came back
      }
      return fail("invalid_grant");
    }
    setWorkspace(g.workspaceId);
    if (!safeEqual(g.clientId, clientId) || g.status !== "active" || !g.refreshExpiresAt || g.refreshExpiresAt.getTime() < Date.now()) return fail("invalid_grant");
    return (await stillAllowed(g)) ?? (await issue(g, { status: "active", refreshHash: h }));
  }
  return fail("unsupported_grant_type");
}

/** RFC 7009: always succeeds from the caller's view. A token only revokes its own grant, and only for the client it was issued to. */
export async function revokeToken(token: string | null, clientId: string | null): Promise<void> {
  if (!token || token.length > 200 || !clientId) return;
  const h = hashToken(token);
  const t = schema.mcpGrants;
  const [g] = await asSystem(async () => (await db.select().from(t).where(eq(t.accessHash, h)).limit(1)).concat(await db.select().from(t).where(eq(t.refreshHash, h)).limit(1)));
  if (!g || !safeEqual(g.clientId, clientId)) return;
  setWorkspace(g.workspaceId);
  const [c] = await db.select({ name: schema.mcpOauthClients.clientName }).from(schema.mcpOauthClients).where(eq(schema.mcpOauthClients.clientId, g.clientId)).limit(1);
  await db.transaction((tx) => revokeGrant(tx, { ...g, clientName: c?.name }, { id: null }, "client"));
}
