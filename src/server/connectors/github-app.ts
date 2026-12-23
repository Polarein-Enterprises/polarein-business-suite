/*
 * 7.9 AU-8 the GitHub App itself (phase 5). Kept apart from github.ts, which writes rows: disconnect() reaches this file from the
 * alert path (registry, connections), and rules only notify (automations-notify-only.test.ts). No "server-only" import.
 *
 * No GitHub token is ever stored. The person's sign-in token is used once, to see whether they may claim an installation; removing
 * an installation is signed with the app's own key. The only installation token is the one canWrite() makes and drops.
 */
import { createSign } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { pinnedRequest, type PinnedDeps } from "../net/pinned-request";
import { outbound } from "./inbound";

const API = "https://api.github.com";
const headers = { accept: "application/vnd.github+json", "user-agent": "Polarein", "x-github-api-version": "2022-11-28" };
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** The app's own signature: RS256, nine minutes at most. The key is the server's (.env; "\n" may be written out). */
export function appJwt(now = Date.now()): string {
  const s = Math.floor(now / 1000);
  const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: s - 60, exp: s + 480, iss: process.env.GITHUB_APP_ID })}`;
  const key = (process.env.GITHUB_APP_PRIVATE_KEY ?? "").replace(/\\n/g, "\n");
  return `${body}.${createSign("RSA-SHA256").update(body).sign(key, "base64url")}`;
}

/**
 * Whether the person who just signed in at GitHub administers the account this installation belongs to. Being able to see an
 * installation is not enough: GitHub lists it to anyone who can reach one of its repositories. So: their own personal account,
 * or an active "admin" of the organisation (the app's one extra permission: Organisation ▸ Members, read). Anything GitHub
 * won't confirm is a no.
 */
export async function claimableAccount(
  code: string,
  redirectUri: string,
  installationId: string,
  deps: PinnedDeps = outbound,
): Promise<{ account: string } | "not_yours" | "not_admin" | "failed"> {
  try {
    const signIn = await pinnedRequest("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": "Polarein" },
      body: JSON.stringify({ client_id: process.env.GITHUB_APP_CLIENT_ID, client_secret: process.env.GITHUB_APP_CLIENT_SECRET, code, redirect_uri: redirectUri }),
    }, deps);
    const token = (JSON.parse(signIn.body.toString()) as { access_token?: unknown }).access_token;
    if (signIn.status !== 200 || typeof token !== "string") return "failed";
    const get = async (path: string) => {
      const res = await pinnedRequest(`${API}${path}`, { headers: { ...headers, authorization: `Bearer ${token}` }, maxBytes: 2_000_000 }, deps);
      return { status: res.status, json: res.status === 200 ? (JSON.parse(res.body.toString()) as Record<string, unknown>) : null };
    };
    for (let page = 1; page <= 5; page++) {
      const res = await get(`/user/installations?per_page=100&page=${page}`);
      if (!res.json) return "failed";
      const list = (res.json.installations ?? []) as { id: number; account?: { id?: number; login?: string; type?: string } }[];
      const account = list.find((i) => String(i.id) === installationId)?.account;
      if (account?.login) {
        if (account.type === "User") return (await get("/user")).json?.id === account.id ? { account: account.login } : "not_admin";
        const membership = (await get(`/user/memberships/orgs/${encodeURIComponent(account.login)}`)).json;
        return account.type === "Organization" && membership?.state === "active" && membership.role === "admin" ? { account: account.login } : "not_admin";
      }
      if (list.length < 100) break;
    }
    return "not_yours";
  } catch {
    return "failed";
  }
}

/**
 * Whether this GitHub user may write to the repository. The webhook doesn't say (author_association is not a permission),
 * so GitHub is asked, with an installation token made for this one question and kept nowhere. Null: GitHub couldn't be asked.
 */
export async function canWrite(installationId: string, repository: string, login: string, deps: PinnedDeps = outbound): Promise<boolean | null> {
  if (!/^\d+$/.test(installationId) || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[\w-]+(\[bot\])?$/.test(login)) return false;
  try {
    const made = await pinnedRequest(`${API}/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: { ...headers, authorization: `Bearer ${appJwt()}`, "content-type": "application/json" },
      body: JSON.stringify({ permissions: { metadata: "read" } }),
      timeoutMs: 4000,
    }, deps);
    const token = (JSON.parse(made.body.toString()) as { token?: unknown }).token;
    if (made.status !== 201 || typeof token !== "string") return null;
    const res = await pinnedRequest(`${API}/repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`, { headers: { ...headers, authorization: `Bearer ${token}` }, timeoutMs: 4000 }, deps);
    const permission = (JSON.parse(res.body.toString()) as { permission?: unknown }).permission;
    if (res.status !== 200 && res.status !== 404) return null;
    return res.status === 200 && (permission === "admin" || permission === "write");
  } catch {
    return null;
  }
}

/** Removes the app's installation, for disconnect(). */
export async function revokeGithub(connectionId: string, deps: PinnedDeps = outbound): Promise<void> {
  const [row] = await db.select({ externalId: schema.connections.externalId }).from(schema.connections).where(eq(schema.connections.id, connectionId));
  if (!row?.externalId || !/^\d+$/.test(row.externalId)) return;
  const res = await pinnedRequest(`${API}/app/installations/${row.externalId}`, { method: "DELETE", headers: { ...headers, authorization: `Bearer ${appJwt()}` } }, deps);
  // 404: removed at GitHub already.
  if (res.status !== 204 && res.status !== 404) throw new Error("GitHub did not remove the installation");
}
