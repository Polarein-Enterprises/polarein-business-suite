/*
 * 7.9 AU-8 the GitHub App itself (phase 5). Kept apart from github.ts, which writes rows: disconnect() reaches this file from the
 * alert path (registry, connections), and rules only notify (automations-notify-only.test.ts). No "server-only" import.
 *
 * No GitHub token is ever stored. The person's sign-in token is used once, to see which installations they may claim; removing
 * an installation is signed with the app's own key. Nothing else calls GitHub, so no installation token is made at all.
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

export type Installation = { id: string; account: string };

/** The installations of this app that the person who just signed in at GitHub may reach. Null when GitHub refuses. */
export async function userInstallations(code: string, redirectUri: string, deps: PinnedDeps = outbound): Promise<Installation[] | null> {
  try {
    const signIn = await pinnedRequest("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "user-agent": "Polarein" },
      body: JSON.stringify({ client_id: process.env.GITHUB_APP_CLIENT_ID, client_secret: process.env.GITHUB_APP_CLIENT_SECRET, code, redirect_uri: redirectUri }),
    }, deps);
    const token = (JSON.parse(signIn.body.toString()) as { access_token?: unknown }).access_token;
    if (signIn.status !== 200 || typeof token !== "string") return null;
    const out: Installation[] = [];
    for (let page = 1; page <= 5; page++) {
      const res = await pinnedRequest(`${API}/user/installations?per_page=100&page=${page}`, { headers: { ...headers, authorization: `Bearer ${token}` }, maxBytes: 2_000_000 }, deps);
      if (res.status !== 200) return null;
      const list = (JSON.parse(res.body.toString()) as { installations?: { id: number; account?: { login?: string } }[] }).installations ?? [];
      out.push(...list.map((i) => ({ id: String(i.id), account: i.account?.login ?? "GitHub" })));
      if (list.length < 100) break;
    }
    return out;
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
