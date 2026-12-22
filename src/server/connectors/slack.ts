/*
 * 7.9 AU-6 Slack (docs/spec/7.9-build-plan.md sections 4 and 7). Loaded by the collab process: no "server-only" import. Every
 * call goes through pinnedRequest, with a time and size limit; `deps` is for tests (a local fake). The bot token is read per
 * call, sent only in the Authorization header, and never logged. Retries and "told" records are the caller's (rules/deliver).
 */
import { translator } from "../../i18n/translator";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db, schema } from "../db";
import { pinnedRequest, type PinnedDeps } from "../net/pinned-request";
import { activeConnection, auditConnection, ConnectorError, createConnection, cut, disconnect, logEvent, markFailed, markOk, readSecrets, writeSecrets, type Connection } from "./connections";

const say = translator(undefined, "connectors");

/** The PRD's five, and channels:read, without which the public channels can't be listed to choose from. */
export const SLACK_SCOPES = ["chat:write", "chat:write.public", "im:write", "users:read", "users:read.email", "channels:read"] as const;

export type SlackTargetUser = { userId: string } | { channelId: string };
export type SlackResult = { ok: true } | { ok: false; reason: "not_connected" | "no_slack_user" | "failed" };

/** Errors after which the token will not work again: the connection needs attention. */
const REVOKED = new Set(["invalid_auth", "token_revoked", "token_expired", "account_inactive", "not_authed", "org_login_required", "missing_scope"]);
const TIMEOUT_MS = 10_000;

class SlackRefused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** One Web API call. Slack answers 200 with ok:false for a refusal; `code` is its short error name. */
async function call<T>(method: string, token: string | null, params: Record<string, string>, deps?: PinnedDeps): Promise<T> {
  const res = await pinnedRequest(
    `https://slack.com/api/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: new URLSearchParams(params).toString(),
      timeoutMs: TIMEOUT_MS,
      maxBytes: 4 * 1024 * 1024,
    },
    deps,
  );
  if (res.status === 429) throw new SlackRefused("ratelimited");
  if (res.status !== 200) throw new SlackRefused(`http_${res.status}`);
  let body: { ok?: boolean; error?: string };
  try {
    body = JSON.parse(res.body.toString("utf8"));
  } catch {
    throw new SlackRefused("bad_answer");
  }
  if (!body.ok) throw new SlackRefused(/^[a-z0-9_]{1,60}$/.test(body.error ?? "") ? body.error! : "unknown_error");
  return body as T;
}

/** Records a failed call on the connection and in its log. Never throws the Slack error on. */
async function failed(connection: Connection, e: unknown): Promise<void> {
  const code = e instanceof SlackRefused ? e.code : "network";
  const revoked = REVOKED.has(code);
  const sentence = say(revoked ? "error.slackRevoked" : "error.slackFailed", { code });
  await markFailed(connection.id, sentence, { revoked });
  await logEvent({ connectionId: connection.id, direction: "out", status: "failed", summary: sentence });
}

/** Text for Slack: <, > and & are its markup (links, @channel), so what a person typed must not carry them. */
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A link to PBS as Slack writes it; anything that is not an http address is left out. */
function link(url: string): string {
  try {
    const u = new URL(url, process.env.APP_URL || undefined);
    return u.protocol === "https:" || u.protocol === "http:" ? `\n<${u.href.replace(/[<>|]/g, encodeURIComponent)}|${say("slack.open")}>` : "";
  } catch {
    return "";
  }
}

/** The Slack user with the same email as the PBS person (active, in this organisation), or null. */
async function slackUserOf(workspaceId: string, userId: string, token: string, deps?: PinnedDeps): Promise<string | null> {
  const u = schema.users;
  const [person] = await db.select({ email: u.email }).from(u).where(and(eq(u.id, userId), eq(u.workspaceId, workspaceId), eq(u.active, true), isNull(u.removedAt)));
  if (!person) return null;
  try {
    const found = await call<{ user?: { id?: string; deleted?: boolean } }>("users.lookupByEmail", token, { email: person.email }, deps);
    return found.user?.id && !found.user.deleted ? found.user.id : null;
  } catch (e) {
    if (e instanceof SlackRefused && e.code === "users_not_found") return null;
    throw e;
  }
}

/**
 * A direct message to the Slack user with the PBS person's email, or a post in a channel. Never throws for a Slack refusal: the
 * caller falls back to the inbox on "not_connected" and "no_slack_user".
 */
export async function postSlack(workspaceId: string, target: SlackTargetUser, message: { text: string; url: string }, deps?: PinnedDeps): Promise<SlackResult> {
  const connection = await activeConnection(workspaceId, "slack");
  const token = connection ? (await readSecrets(connection.id))?.botToken : undefined;
  if (!connection || !token) return { ok: false, reason: "not_connected" };
  try {
    let channel: string;
    if ("userId" in target) {
      const who = await slackUserOf(workspaceId, target.userId, token, deps);
      if (!who) {
        await logEvent({ connectionId: connection.id, direction: "out", status: "refused", summary: say("log.noSlackUser") });
        return { ok: false, reason: "no_slack_user" };
      }
      channel = (await call<{ channel: { id: string } }>("conversations.open", token, { users: who }, deps)).channel.id;
    } else channel = target.channelId;
    await call("chat.postMessage", token, { channel, text: escape(cut(message.text, 3000)) + link(message.url), unfurl_links: "false", unfurl_media: "false" }, deps);
  } catch (e) {
    await failed(connection, e);
    return { ok: false, reason: "failed" };
  }
  await markOk(connection.id);
  await logEvent({ connectionId: connection.id, direction: "out", status: "ok", summary: say("userId" in target ? "log.sentDirect" : "log.sentChannel") });
  return { ok: true };
}

/** Public channels of the connected Slack workspace; empty when not connected or Slack refuses. */
export async function listSlackChannels(workspaceId: string, deps?: PinnedDeps): Promise<{ id: string; name: string }[]> {
  const connection = await activeConnection(workspaceId, "slack");
  const token = connection ? (await readSecrets(connection.id))?.botToken : undefined;
  if (!connection || !token) return [];
  const out: { id: string; name: string }[] = [];
  try {
    let cursor = "";
    // ponytail: at most 1000 channels; a firm with more needs a search box.
    for (let page = 0; page < 5; page++) {
      const got = await call<{ channels?: { id: string; name: string }[]; response_metadata?: { next_cursor?: string } }>(
        "conversations.list", token, { types: "public_channel", exclude_archived: "true", limit: "200", ...(cursor ? { cursor } : {}) }, deps);
      out.push(...(got.channels ?? []).map((x) => ({ id: String(x.id), name: String(x.name) })));
      cursor = got.response_metadata?.next_cursor ?? "";
      if (!cursor) break;
    }
  } catch (e) {
    await failed(connection, e);
    return out;
  }
  await markOk(connection.id);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Revokes the bot token at Slack. Throws when Slack can't be reached or refuses for another reason (disconnect logs it). */
export async function revokeSlack(connectionId: string, deps?: PinnedDeps): Promise<void> {
  const token = (await readSecrets(connectionId))?.botToken;
  if (!token) return;
  try {
    await call("auth.revoke", token, {}, deps);
  } catch (e) {
    if (!(e instanceof SlackRefused && REVOKED.has(e.code))) throw e;
  }
}

export type SlackGrant = { botToken: string; teamId: string; teamName: string; scopes: string[] };

/** The end of "Add to Slack": the code for a bot token. Null when Slack refuses it. */
export async function exchangeSlackCode(code: string, redirectUri: string, deps?: PinnedDeps): Promise<SlackGrant | null> {
  try {
    const got = await call<{ access_token?: string; scope?: string; team?: { id?: string; name?: string } }>(
      "oauth.v2.access", null, { code, redirect_uri: redirectUri, client_id: process.env.SLACK_CLIENT_ID ?? "", client_secret: process.env.SLACK_CLIENT_SECRET ?? "" }, deps);
    if (!got.access_token || !got.team?.id) return null;
    return { botToken: got.access_token, teamId: got.team.id, teamName: got.team.name ?? "Slack", scopes: (got.scope ?? "").split(",").filter(Boolean) };
  } catch {
    return null;
  }
}

/**
 * Saves the installation: the same Slack team again refreshes the connection (its old token is not revoked: Slack hands out the
 * same bot token); another team replaces the old connection. A team connected to another organisation is refused.
 */
export async function saveSlackInstall(user: { id: string; workspaceId: string }, grant: SlackGrant): Promise<void> {
  const c = schema.connections;
  const mine = and(eq(c.workspaceId, user.workspaceId), eq(c.connectorKey, "slack"), ne(c.status, "disconnected"));
  const before = await db.select().from(c).where(mine);
  const same = before.find((x) => x.externalId === grant.teamId);
  try {
    if (same)
      await db.transaction(async (tx) => {
        await tx.update(c).set({ status: "active", name: cut(grant.teamName, 200), scopes: grant.scopes, lastError: null, updatedAt: new Date() }).where(eq(c.id, same.id));
        await writeSecrets(tx, same, { botToken: grant.botToken });
        await auditConnection(tx, same, "connector.reconnected", user.id);
      });
    else
      await createConnection({ workspaceId: user.workspaceId, key: "slack", name: grant.teamName, createdBy: user.id, externalId: grant.teamId, scopes: grant.scopes, secrets: { botToken: grant.botToken } });
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
    if (code === "23505") throw new ConnectorError(say("error.slackTaken"));
    throw e;
  }
  for (const old of before) if (old.id !== same?.id) await disconnect(user, old.id);
}
