import { isValidChallenge } from "./pkce";

export type OAuthScope = "read" | "write" | "app";
const SCOPES: readonly OAuthScope[] = ["read", "write", "app"];

export type AuthorizeParams = { clientId: string; redirectUri: string; codeChallenge: string; resource: string; scopes: OAuthScope[]; state: string | null };
/** `redirectable` is false while client_id or redirect_uri are unverified: never redirect an error then. */
export type ParamResult = { ok: true; value: AuthorizeParams } | { ok: false; error: "invalid_request" | "unsupported_response_type" | "invalid_scope" | "invalid_target"; redirectable: boolean };

type Input = URLSearchParams | Record<string, string | string[] | undefined>;
function one(input: Input, k: string): string | null | undefined {
  if (input instanceof URLSearchParams) { const a = input.getAll(k); return a.length > 1 ? undefined : (a[0] ?? null); }
  const v = input[k];
  if (Array.isArray(v)) return v.length > 1 ? undefined : (v[0] ?? null);
  return v ?? null;
}

export function parseScope(raw: string | null | undefined): OAuthScope[] | null {
  const parts = (raw ?? "read").split(" ").filter(Boolean);
  if (parts.length === 0 || parts.length > 3 || !parts.every((p): p is OAuthScope => (SCOPES as readonly string[]).includes(p))) return null;
  const set = new Set<OAuthScope>(parts);
  set.add("read"); // read is always present
  return [...set];
}

/** Strict /oauth/authorize validation: duplicates, unknown scopes, wrong resource or non-S256 PKCE are refused. */
export function validateAuthorizeParams(input: Input, serverResource: string): ParamResult {
  const get = (k: string) => one(input, k);
  const clientId = get("client_id"), redirectUri = get("redirect_uri");
  if (!clientId || !redirectUri || clientId.length > 200 || redirectUri.length > 2000) return { ok: false, error: "invalid_request", redirectable: false };
  const bad = (error: Extract<ParamResult, { ok: false }>["error"]): ParamResult => ({ ok: false, error, redirectable: true });
  for (const k of ["response_type", "code_challenge", "code_challenge_method", "resource", "scope", "state"]) if (get(k) === undefined) return bad("invalid_request");
  if (get("response_type") !== "code") return bad("unsupported_response_type");
  const challenge = get("code_challenge");
  if (get("code_challenge_method") !== "S256" || !isValidChallenge(challenge)) return bad("invalid_request");
  if (get("resource") !== serverResource) return bad("invalid_target");
  const scopes = parseScope(get("scope"));
  if (!scopes) return bad("invalid_scope");
  const state = get("state") ?? null;
  if (state !== null && (state.length > 512 || /[\x00-\x1f\x7f]/.test(state))) return bad("invalid_request");
  return { ok: true, value: { clientId, redirectUri, codeChallenge: challenge, resource: serverResource, scopes, state } };
}

/** RFC 7591 registration body for a public client. */
export function validateRegistration(body: unknown): { ok: true; clientName: string; redirectUris: unknown; scope: OAuthScope[] } | { ok: false } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false };
  const b = body as Record<string, unknown>;
  const name = typeof b.client_name === "string" ? b.client_name.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 100) : "";
  if (!name) return { ok: false };
  if (b.token_endpoint_auth_method !== undefined && b.token_endpoint_auth_method !== "none") return { ok: false };
  if (b.grant_types !== undefined && !(Array.isArray(b.grant_types) && b.grant_types.every((g) => g === "authorization_code" || g === "refresh_token"))) return { ok: false };
  const scope = parseScope(typeof b.scope === "string" ? b.scope : "read write");
  if (!scope || scope.includes("app")) return { ok: false }; // `app` is for first-party clients only
  return { ok: true, clientName: name, redirectUris: b.redirect_uris, scope };
}
