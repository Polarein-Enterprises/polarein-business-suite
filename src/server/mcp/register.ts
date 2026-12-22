/* 7.7 SN-12: RFC 7591 dynamic client registration. Public clients only (no secret exists), rate limited per address. */
import "server-only";
import { randomBytes } from "node:crypto";
import { validateRegistration } from "@/lib/mcp/oauth-params";
import { checkRedirectList } from "@/lib/mcp/redirect";
import { db, schema } from "../db";
import { hit } from "../rate-limit";

export const REGISTER_PER_HOUR = 20;
/** No known address (no trusted proxy): everyone shares one bucket, so it is far larger. */
export const REGISTER_PER_HOUR_NO_IP = 1000;

export type RegisterResult = { status: 201; body: Record<string, unknown> } | { status: 400 | 429; body: { error: string; error_description?: string } };

export async function registerClient(body: unknown, ip: string | null): Promise<RegisterResult> {
  const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
  if ((await hit(`mcp-register:${ip ?? "unknown"}`, hour)) > (ip ? REGISTER_PER_HOUR : REGISTER_PER_HOUR_NO_IP)) return { status: 429, body: { error: "temporarily_unavailable", error_description: "Too many registrations." } };
  const v = validateRegistration(body);
  if (!v.ok) return { status: 400, body: { error: "invalid_client_metadata" } };
  const list = checkRedirectList(v.redirectUris);
  if (!list.ok) return { status: 400, body: { error: "invalid_redirect_uri", error_description: `Redirect URIs: ${list.reason}.` } };
  const clientId = `mcpc_${randomBytes(18).toString("base64url").slice(0, 24)}`;
  const scope = v.scope.join(" ");
  await db.insert(schema.mcpOauthClients).values({ clientId, clientName: v.clientName, redirectUris: list.uris, scope, registeredIp: ip });
  return {
    status: 201,
    body: {
      client_id: clientId,
      client_name: v.clientName,
      redirect_uris: list.uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope,
      client_id_issued_at: Math.floor(Date.now() / 1000),
    },
  };
}
