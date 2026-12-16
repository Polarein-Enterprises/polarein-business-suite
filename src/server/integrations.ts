/*
 * 7.3 phase B: keys and connections. getCredential(workspace, provider) is the one lookup: a saved credential first,
 * then the environment variable. Secrets are sealed with secret-box and only ever opened inside this file and the
 * adapters that call getCredential; the view returned to the browser carries "set" and the last 4 characters.
 * No "server-only": the collab worker and tests load it too.
 */
import { and, eq } from "drizzle-orm";
import { hintOf, providerDef, type ProviderDef } from "../lib/integrations";
import { db, schema } from "./db";
import { open, seal } from "./secret-box";

const { integrationCredentials: ic, auditLog } = schema;
type Provider = (typeof schema.INTEGRATION_PROVIDERS)[number];
type Fetch = typeof fetch;

export type Credential = { values: Record<string, string>; source: "saved" | "env" };
type Row = typeof ic.$inferSelect;

const rowOf = async (workspaceId: string, provider: string) => (await db.select().from(ic).where(and(eq(ic.workspaceId, workspaceId), eq(ic.provider, provider as Provider))))[0] ?? null;

/** The saved values of a row (public fields plus opened secrets), or "unreadable" when APP_SECRET changed. */
function savedValues(row: Row | null): Record<string, string> | "unreadable" | null {
  if (!row) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(row.publicConfig)) if (typeof v === "string" && !k.startsWith("_")) out[k] = v;
  if (row.secretSealed) {
    try {
      Object.assign(out, JSON.parse(open(row.secretSealed)) as Record<string, string>);
    } catch {
      return "unreadable";
    }
  }
  return out;
}

const complete = (def: ProviderDef, v: Record<string, string>) => def.fields.every((f) => f.optional || Boolean(v[f.key]));
const envValues = (def: ProviderDef, env: Record<string, string | undefined>) => Object.fromEntries(def.fields.flatMap((f) => (f.env && env[f.env] ? [[f.key, env[f.env]!]] : [])));

/** What the app should use for this provider right now: saved credential, else environment, else null. */
export async function getCredential(workspaceId: string, provider: string, env: Record<string, string | undefined> = process.env): Promise<Credential | null> {
  const def = providerDef(provider);
  if (!def) return null;
  const saved = savedValues(await rowOf(workspaceId, provider));
  if (saved && saved !== "unreadable" && complete(def, saved)) return { values: saved, source: "saved" };
  const e = envValues(def, env);
  return complete(def, e) ? { values: e, source: "env" } : null;
}

/** A video provider is on unless an admin switched it off (publicConfig._disabled). Not having a key is a different state: see the adapters' availability. */
export async function isEnabled(workspaceId: string, provider: string): Promise<boolean> {
  return (await rowOf(workspaceId, provider))?.publicConfig._disabled !== true;
}

export async function setEnabled(workspaceId: string, actorId: string, provider: string, enabled: boolean) {
  const def = providerDef(provider);
  if (!def || def.group !== "video") throw new IntegrationError("Unknown meeting provider.");
  const row = await rowOf(workspaceId, provider);
  const pub = { ...(row?.publicConfig ?? {}) };
  if (enabled) delete pub._disabled;
  else pub._disabled = true;
  if (row) await db.update(ic).set({ publicConfig: pub, updatedBy: actorId, updatedAt: new Date() }).where(eq(ic.id, row.id));
  else await db.insert(ic).values({ workspaceId, provider: provider as Provider, publicConfig: pub, status: "saved", updatedBy: actorId });
  await db.insert(auditLog).values({ workspaceId, actorId, action: enabled ? "integration.enable" : "integration.disable", detail: { provider } });
}

/* The browser's view --------------------------------------------------------------------------------------- */

export type FieldView = { key: string; label: string; secret: boolean; placeholder?: string; env?: string; value: string; set: boolean; hint: string };
export type IntegrationView = {
  id: string;
  label: string;
  group: ProviderDef["group"];
  blurb: string;
  usedBy: string;
  connectable: boolean;
  testable: boolean;
  /** Video providers only: false when an admin switched it off. */
  enabled: boolean;
  /** empty: nothing; saved: values in the database; env: only an environment variable; unreadable: sealed under another APP_SECRET. */
  state: "empty" | "saved" | "env" | "unreadable";
  fields: FieldView[];
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
};

export async function listIntegrations(workspaceId: string, env: Record<string, string | undefined> = process.env): Promise<IntegrationView[]> {
  const rows = await db.select().from(ic).where(eq(ic.workspaceId, workspaceId));
  const { PROVIDERS } = await import("../lib/integrations");
  return PROVIDERS.map((def) => {
    const row = rows.find((r) => r.provider === def.id) ?? null;
    const saved = savedValues(row);
    const hints = (row?.publicConfig._hints ?? {}) as Record<string, string>;
    const hasSaved = Boolean(row && (row.secretSealed || Object.keys(row.publicConfig).some((k) => !k.startsWith("_"))));
    const e = envValues(def, env);
    const fromEnv = !hasSaved && Object.keys(e).length > 0;
    const state: IntegrationView["state"] = saved === "unreadable" ? "unreadable" : hasSaved ? "saved" : fromEnv ? "env" : "empty";
    const vals = saved === "unreadable" || !saved ? {} : saved;
    return {
      id: def.id,
      label: def.label,
      group: def.group,
      blurb: def.blurb,
      usedBy: def.usedBy,
      connectable: Boolean(def.connectable),
      testable: def.testable,
      enabled: row?.publicConfig._disabled !== true,
      state,
      fields: def.fields.map((f) => {
        // A secret's value is never put in the view, only whether it is set and its last 4 characters.
        const set = f.secret ? Boolean(row?.secretSealed && (hints[f.key] !== undefined || vals[f.key])) || (fromEnv && Boolean(e[f.key])) : Boolean(vals[f.key] || (fromEnv && e[f.key]));
        return { key: f.key, label: f.label, secret: f.secret, placeholder: f.placeholder, env: f.env, value: f.secret ? "" : (vals[f.key] ?? (fromEnv ? (e[f.key] ?? "") : "")), set, hint: f.secret ? (fromEnv && !hasSaved ? hintOf(e[f.key] ?? "") : (hints[f.key] ?? "")) : "" };
      }),
      lastTestedAt: row?.lastTestedAt?.toISOString() ?? null,
      lastTestOk: row?.lastTestOk ?? null,
      lastTestError: row?.lastTestError ?? null,
    };
  });
}

/* Save and remove --------------------------------------------------------------------------------------------- */

export class IntegrationError extends Error {}

/** Saves the fields that are given (empty string keeps the saved value). Returns nothing: the screen reloads the masked view. */
export async function saveIntegration(workspaceId: string, actorId: string, provider: string, input: Record<string, string>) {
  const def = providerDef(provider);
  if (!def) throw new IntegrationError("Unknown connection.");
  if ((process.env.APP_SECRET ?? "").length < 32 && def.fields.some((f) => f.secret && input[f.key]?.trim())) throw new IntegrationError("Set APP_SECRET in .env first (openssl rand -hex 32): keys are encrypted with it.");
  const row = await rowOf(workspaceId, provider);
  const prev = savedValues(row);
  const old = prev && prev !== "unreadable" ? prev : {};
  const hints = { ...((row?.publicConfig._hints ?? {}) as Record<string, string>) };
  const pub: Record<string, unknown> = row?.publicConfig._disabled ? { _disabled: true } : {};
  const sec: Record<string, string> = {};
  for (const f of def.fields) {
    const given = (input[f.key] ?? "").trim();
    if (given.length > 2000) throw new IntegrationError(`${f.label} is too long.`);
    const v = given || old[f.key] || "";
    if (!v) continue;
    if (f.secret) {
      sec[f.key] = v;
      if (given) hints[f.key] = hintOf(v);
    } else pub[f.key] = v;
  }
  if (def.id === "jitsi" && pub.baseUrl && !/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(String(pub.baseUrl))) throw new IntegrationError("The Jitsi address must start with https://");
  if (def.id === "jitsi" && Boolean(pub.appId) !== Boolean(sec.appSecret)) throw new IntegrationError("Enter both the JWT app ID and the JWT app secret, or neither.");
  const set = {
    publicConfig: { ...pub, _hints: hints },
    secretSealed: Object.keys(sec).length ? seal(JSON.stringify(sec)) : null,
    secretHint: Object.values(hints)[0] ?? null,
    status: "saved" as const,
    lastTestedAt: null,
    lastTestOk: null,
    lastTestError: null,
    updatedBy: actorId,
    updatedAt: new Date(),
  };
  await db.insert(ic).values({ workspaceId, provider: provider as Provider, ...set }).onConflictDoUpdate({ target: [ic.workspaceId, ic.provider], set });
  await db.insert(auditLog).values({ workspaceId, actorId, action: "integration.save", detail: { provider, fields: Object.keys(input).filter((k) => input[k]?.trim()) } });
}

export async function removeIntegration(workspaceId: string, actorId: string, provider: string) {
  if (!providerDef(provider)) throw new IntegrationError("Unknown connection.");
  await db.delete(ic).where(and(eq(ic.workspaceId, workspaceId), eq(ic.provider, provider as Provider)));
  await db.insert(auditLog).values({ workspaceId, actorId, action: "integration.remove", detail: { provider } });
}

/* Provider calls: tokens, and the harmless "test connection" ------------------------------------------------- */

export const ENDPOINTS = {
  anthropicModels: () => (process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com/v1/messages").replace(/\/messages$/, "/models"),
  deepgram: "https://api.deepgram.com/v1/projects",
  // Sarvam has no account endpoint; language detection of one word is the cheapest authenticated call.
  sarvam: "https://api.sarvam.ai/text-lid",
  googleToken: "https://oauth2.googleapis.com/token",
  zoomToken: "https://zoom.us/oauth/token",
  webexToken: "https://webexapis.com/v1/access_token",
  webexMe: "https://webexapis.com/v1/people/me",
  msToken: (tenant: string) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
};

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { "content-type": "application/x-www-form-urlencoded" };
const json = async (r: Response) => (await r.json().catch(() => ({}))) as Record<string, unknown>;

export async function zoomToken(c: Record<string, string>, f: Fetch = fetch): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  try {
    const r = await f(ENDPOINTS.zoomToken, { method: "POST", headers: { ...FORM, authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}` }, body: form({ grant_type: "account_credentials", account_id: c.accountId }), signal: AbortSignal.timeout(15_000) });
    const j = await json(r);
    return r.ok && typeof j.access_token === "string" ? { ok: true, token: j.access_token } : { ok: false, message: "Zoom refused these credentials. Check the Account ID, Client ID and Client secret of the Server-to-Server app, and that the app is activated." };
  } catch {
    return { ok: false, message: "Zoom couldn't be reached." };
  }
}

export async function msToken(c: Record<string, string>, f: Fetch = fetch): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  try {
    const r = await f(ENDPOINTS.msToken(c.tenantId), { method: "POST", headers: FORM, body: form({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret, scope: "https://graph.microsoft.com/.default" }), signal: AbortSignal.timeout(15_000) });
    const j = await json(r);
    return r.ok && typeof j.access_token === "string" ? { ok: true, token: j.access_token } : { ok: false, message: "Microsoft refused these credentials. Check the Tenant ID, Client ID and Client secret (the secret's value, not its ID), and that admin consent was given." };
  } catch {
    return { ok: false, message: "Microsoft couldn't be reached." };
  }
}

/** Runs the provider's harmless check with the credential in use; stores the result. Never makes a call without a credential. */
export async function testIntegration(workspaceId: string, provider: string, f: Fetch = fetch, userId?: string): Promise<{ ok: boolean; message: string }> {
  const def = providerDef(provider);
  if (!def) return { ok: false, message: "Unknown connection." };
  const saved = savedValues(await rowOf(workspaceId, provider));
  if (saved === "unreadable") return { ok: false, message: "The saved key can't be read (APP_SECRET changed). Enter it again." };
  const cred = await getCredential(workspaceId, provider);
  if (!cred) return { ok: false, message: `Add your ${def.label} key first.` };
  const c = cred.values;
  let out: { ok: boolean; message: string };
  try {
    if (provider === "anthropic") {
      const r = await f(ENDPOINTS.anthropicModels(), { headers: { "x-api-key": c.apiKey, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(15_000) });
      out = r.ok ? { ok: true, message: "The key works." } : { ok: false, message: r.status === 401 || r.status === 403 ? "Anthropic refused this key." : "Anthropic didn't answer as expected. Try again." };
    } else if (provider === "deepgram") {
      const r = await f(ENDPOINTS.deepgram, { headers: { authorization: `Token ${c.apiKey}` }, signal: AbortSignal.timeout(15_000) });
      out = r.ok ? { ok: true, message: "The key works." } : { ok: false, message: r.status === 401 || r.status === 403 ? "Deepgram refused this key." : "Deepgram didn't answer as expected. Try again." };
    } else if (provider === "sarvam") {
      const r = await f(ENDPOINTS.sarvam, { method: "POST", headers: { "api-subscription-key": c.apiKey, "content-type": "application/json" }, body: JSON.stringify({ input: "hello" }), signal: AbortSignal.timeout(15_000) });
      // Only a refusal of the key is a failure; a 4xx about the request body still means Sarvam accepted the key.
      out = r.status === 401 || r.status === 403 ? { ok: false, message: "Sarvam refused this key." } : r.status < 500 ? { ok: true, message: "The key works." } : { ok: false, message: "Sarvam didn't answer as expected. Try again." };
    } else if (provider === "google") {
      // A made-up code: "invalid_grant" means Google accepted the client, "invalid_client" means it did not.
      const r = await f(ENDPOINTS.googleToken, { method: "POST", headers: FORM, body: form({ grant_type: "authorization_code", code: "pbs-connection-test", client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: "http://localhost/test" }), signal: AbortSignal.timeout(15_000) });
      const j = await json(r);
      out = j.error === "invalid_client" ? { ok: false, message: "Google didn't recognise this client ID and secret." } : { ok: true, message: "Google accepted the client ID and secret." };
    } else if (provider === "zoom") {
      const t = await zoomToken(c, f);
      out = t.ok ? { ok: true, message: "Zoom accepted the credentials." } : { ok: false, message: t.message };
    } else if (provider === "microsoft") {
      const t = await msToken(c, f);
      out = t.ok ? { ok: true, message: "Microsoft accepted the credentials." } : { ok: false, message: t.message };
    } else if (provider === "jitsi") {
      const base = (c.baseUrl || "https://meet.jit.si").replace(/\/+$/, "");
      const r = await f(base, { signal: AbortSignal.timeout(10_000) });
      out = r.status < 500 ? { ok: true, message: `${base} answered.${c.appId && c.appSecret ? " Links will carry a signed token." : ""}` } : { ok: false, message: "The Jitsi server answered with an error." };
    } else if (provider === "webex") {
      // Webex has no organisation-level token: the check is the signed-in person's own grant.
      const { webexAccessToken } = await import("./meetings/platforms");
      const ws = await db.select({ id: schema.users.id, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, userId ?? ""));
      const t = ws[0] ? await webexAccessToken({ workspaceId, userId: ws[0].id, email: ws[0].email }, f) : null;
      if (!t) out = { ok: false, message: "Connect your Webex account below, then test again." };
      else {
        const r = await f(ENDPOINTS.webexMe, { headers: { authorization: `Bearer ${t}` }, signal: AbortSignal.timeout(15_000) });
        out = r.ok ? { ok: true, message: "Webex accepted your connection." } : { ok: false, message: "Webex refused the connection. Connect your account again." };
      }
    } else if (provider === "voice_embed") {
      const r = await f(`${c.url.replace(/\/+$/, "")}/health`, { signal: AbortSignal.timeout(8000) });
      out = r.ok ? { ok: true, message: "The service answered." } : { ok: false, message: "The service answered with an error." };
    } else out = { ok: false, message: "There is no test for this one." };
  } catch {
    out = { ok: false, message: "Couldn't reach the service." };
  }
  const row = await rowOf(workspaceId, provider);
  if (row) await db.update(ic).set({ lastTestedAt: new Date(), lastTestOk: out.ok, lastTestError: out.ok ? null : out.message, status: out.ok ? "ok" : "failed" }).where(eq(ic.id, row.id));
  return out;
}
