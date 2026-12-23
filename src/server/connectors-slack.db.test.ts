/*
 * 7.9 AU-5, AU-6: connections, their secrets and log, and Slack against a local fake (no real call). Skipped without
 * DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/connectors-slack.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { connectionSecrets, connections, connectorEvents, auditLog } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";
import { fakeHttp, type Got } from "./test-support/fake-http";

process.env.APP_URL = "https://pbs.example.com";
process.env.SLACK_CLIENT_ID = "zz-client";
process.env.SLACK_CLIENT_SECRET = "zz-client-secret";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stubFile = (file: string, exports: object) => (req.cache[file] = { id: file, filename: file, loaded: true, exports } as never);
const jar = new Map<string, string>();
stubFile(req.resolve("next/headers"), {
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined),
    set: (n: string, v: string) => void jar.set(n, v),
    delete: (o: { name: string }) => void jar.delete(o.name),
  }),
  headers: async () => new Headers(),
});

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const TOKEN = "xoxb-zz-very-secret-token";

test("7.9 connections and Slack", { skip, timeout: 90_000 }, async (t) => {
  const w = await makeWorld();
  const { db } = w;
  const C = load<typeof import("./connectors/connections")>("connectors/connections");
  const S = load<typeof import("./connectors/slack")>("connectors/slack");
  const { CONNECTORS } = load<typeof import("./connectors/registry")>("connectors/registry");
  const A = load<typeof import("./connector-actions")>("connector-actions");

  let slackError: string | null = null;
  const slack = await fakeHttp((got: Got) => {
    const method = got.path.replace("/api/", "").split("?")[0];
    const p = new URLSearchParams(got.body);
    if (slackError) return { body: { ok: false, error: slackError } };
    if (method === "users.lookupByEmail") return { body: p.get("email")!.startsWith("member-") ? { ok: true, user: { id: "U1" } } : { ok: false, error: "users_not_found" } };
    if (method === "conversations.open") return { body: { ok: true, channel: { id: "D1" } } };
    if (method === "conversations.list") return { body: { ok: true, channels: [{ id: "C2", name: "zz-b" }, { id: "C1", name: "zz-a" }] } };
    if (method === "oauth.v2.access") return { body: { ok: true, access_token: TOKEN, scope: "chat:write,im:write", team: { id: "T1", name: "ZZ team" } } };
    return { body: { ok: true } };
  });
  // Never the real Slack: the registry's revoke is pointed at the fake too.
  CONNECTORS.slack.revoke = (id) => S.revokeSlack(id, slack.deps);
  const sent = () => slack.calls.filter((c) => c.path.startsWith("/api/chat.postMessage")).map((c) => new URLSearchParams(c.body));
  const lines = (id: string) => db.select().from(connectorEvents).where(eq(connectorEvents.connectionId, id));
  const row = async (id: string) => (await db.select().from(connections).where(eq(connections.id, id)))[0]!;

  try {
    await t.test("not connected: nothing is called", async () => {
      assert.deepEqual(await S.postSlack(w.A.id, { userId: w.member.id }, { text: "hi", url: "/p/1" }, slack.deps), { ok: false, reason: "not_connected" });
      assert.deepEqual(await S.listSlackChannels(w.A.id, slack.deps), []);
      assert.equal(slack.calls.length, 0);
    });

    const grant = await S.exchangeSlackCode("zz-code", "https://pbs.example.com/api/connectors/slack/callback", slack.deps);
    assert.equal(grant?.teamId, "T1");
    await S.saveSlackInstall({ id: w.owner.id, workspaceId: w.A.id }, grant!);
    const conn = (await C.activeConnection(w.A.id, "slack"))!;

    await t.test("the token is sealed and in no log, audit line or screen answer", async () => {
      const [secret] = await db.select().from(connectionSecrets).where(eq(connectionSecrets.connectionId, conn.id));
      assert.ok(secret && !secret.sealed.includes(TOKEN));
      assert.equal((await C.readSecrets(conn.id))?.botToken, TOKEN);
      as(w.owner);
      const views = await A.listConnectors();
      const audit = await db.select().from(auditLog).where(eq(auditLog.workspaceId, w.A.id));
      assert.ok(audit.some((a) => a.action === "connector.connected"));
      assert.ok(!JSON.stringify([views, audit, await lines(conn.id)]).includes(TOKEN));
      assert.equal(views.find((v) => v.key === "slack")!.connections[0]!.status, "active");
    });

    await t.test("a direct message by email, with a link; what a person typed can't ping or link", async () => {
      assert.deepEqual(await S.postSlack(w.A.id, { userId: w.member.id }, { text: "<!channel> <http://evil|x> & y", url: "/p/abc" }, slack.deps), { ok: true });
      const m = sent().at(-1)!;
      assert.equal(m.get("channel"), "D1");
      assert.equal(m.get("text"), "&lt;!channel&gt; &lt;http://evil|x&gt; &amp; y\n<https://pbs.example.com/p/abc|Open in Polarein>");
      assert.equal(slack.calls.at(-1)!.headers.authorization, `Bearer ${TOKEN}`);
      assert.ok((await row(conn.id)).lastOkAt);
      assert.ok(!JSON.stringify(await lines(conn.id)).includes("evil"), "no content in the log");
    });

    await t.test("a channel; no Slack account; another organisation's person", async () => {
      assert.deepEqual(await S.postSlack(w.A.id, { channelId: "C9" }, { text: "t", url: "javascript:alert(1)" }, slack.deps), { ok: true });
      assert.equal(sent().at(-1)!.get("channel"), "C9");
      assert.equal(sent().at(-1)!.get("text"), "t", "no unsafe link");
      const n = sent().length;
      assert.deepEqual(await S.postSlack(w.A.id, { userId: w.admin.id }, { text: "t", url: "/" }, slack.deps), { ok: false, reason: "no_slack_user" });
      const lookups = slack.calls.length;
      assert.deepEqual(await S.postSlack(w.A.id, { userId: w.bOwner.id }, { text: "t", url: "/" }, slack.deps), { ok: false, reason: "no_slack_user" });
      assert.equal(slack.calls.length, lookups, "their email is not sent to Slack");
      assert.equal(sent().length, n);
      assert.deepEqual((await S.listSlackChannels(w.A.id, slack.deps)).map((c) => c.id), ["C1", "C2"]);
    });

    await t.test("a revoked token needs attention after one call, and recovers", async () => {
      slackError = "token_revoked";
      assert.deepEqual(await S.postSlack(w.A.id, { channelId: "C9" }, { text: "t", url: "/" }, slack.deps), { ok: false, reason: "failed" });
      assert.equal((await row(conn.id)).status, "needs_attention");
      assert.match((await row(conn.id)).lastError!, /Connect again/);
      slackError = "channel_not_found";
      await S.postSlack(w.A.id, { channelId: "C9" }, { text: "t", url: "/" }, slack.deps);
      slackError = null;
      await S.postSlack(w.A.id, { channelId: "C9" }, { text: "t", url: "/" }, slack.deps);
      assert.equal((await row(conn.id)).status, "active");
    });

    await t.test("the same external event is logged once, only when it was ok", async () => {
      const line = { connectionId: conn.id, direction: "in" as const, summary: "x".repeat(400), externalEventId: "e1" };
      assert.equal(await C.logEvent({ ...line, status: "failed" }), "new");
      assert.equal(await C.logEvent({ ...line, status: "ok" }), "new");
      assert.equal(await C.logEvent({ ...line, status: "ok" }), "duplicate");
      assert.ok((await lines(conn.id)).every((l) => Array.from(l.summary).length <= 300));
    });

    await t.test("only the organisation's owners and admins; another organisation reads as not found", async () => {
      as(w.member);
      await assert.rejects(A.listConnectors(), /Only owners and admins/);
      await assert.rejects(A.disconnectConnector(conn.id), /Only owners and admins/);
      as(w.bOwner);
      await assert.rejects(A.disconnectConnector(conn.id), /not found/i);
      await assert.rejects(A.connectorLog(conn.id), /not found/i);
      assert.equal((await A.listConnectors()).flatMap((v) => v.connections).length, 0);
      assert.deepEqual(await A.connectorSlackChannels(), []);
      await assert.rejects(C.disconnect({ id: w.bOwner.id, workspaceId: w.B.id }, conn.id), /not found/i);
      assert.equal((await row(conn.id)).status, "active");
    });

    await t.test("a Slack team belongs to one organisation", async () => {
      await assert.rejects(S.saveSlackInstall({ id: w.bOwner.id, workspaceId: w.B.id }, grant!), /another organisation/);
      assert.equal((await C.activeConnection(w.B.id, "slack")), null);
    });

    await t.test("disconnect revokes and deletes the secrets, also when Slack is down", async () => {
      slackError = "internal_error";
      as(w.owner);
      await A.disconnectConnector(conn.id);
      slackError = null;
      assert.ok(slack.calls.some((c) => c.path === "/api/auth.revoke"));
      assert.equal((await row(conn.id)).status, "disconnected");
      assert.equal((await db.select().from(connectionSecrets).where(eq(connectionSecrets.connectionId, conn.id))).length, 0);
      assert.ok((await lines(conn.id)).some((l) => /Remove the app there too/.test(l.summary)));
      assert.equal(await C.readSecrets(conn.id), null);
      await C.markOk(conn.id);
      assert.equal((await row(conn.id)).status, "disconnected");
      assert.deepEqual(await S.postSlack(w.A.id, { channelId: "C9" }, { text: "t", url: "/" }, slack.deps), { ok: false, reason: "not_connected" });
    });

    await t.test("the sign-in routes: admins only, and the state must be this person's", async () => {
      const start = load<typeof import("../app/api/connectors/slack/route")>("../app/api/connectors/slack/route");
      const real = load<typeof import("./connectors/slack")>("connectors/slack");
      const exchanged: string[] = [];
      stubFile(req.resolve(`${process.cwd()}/src/server/connectors/slack.ts`), { ...real, exchangeSlackCode: async (code: string) => (exchanged.push(code), { ...grant!, teamId: "T2" }) });
      const back = load<typeof import("../app/api/connectors/slack/callback/route")>("../app/api/connectors/slack/callback/route");
      const go = async (path: string, handler: (r: Request) => Promise<Response>) => (await handler(new Request(`https://pbs.example.com${path}`))).headers.get("location")!;

      as(w.member);
      assert.match(await go("/api/connectors/slack", start.GET), /connect=forbidden/);
      as(w.owner);
      const to = new URL(await go("/api/connectors/slack", start.GET));
      assert.equal(to.origin, "https://slack.com");
      const state = to.searchParams.get("state")!;
      const cookie = jar.get("pbs_conn_slack")!;
      as(w.admin); // someone else's callback
      assert.match(await go(`/api/connectors/slack/callback?code=c1&state=${state}`, back.GET), /connect=failed/);
      jar.set("pbs_conn_slack", cookie);
      as({ ...w.owner, role: "member" }); // no longer an admin
      assert.match(await go(`/api/connectors/slack/callback?code=c2&state=${state}`, back.GET), /connect=forbidden/);
      jar.set("pbs_conn_slack", cookie);
      as(w.owner);
      assert.match(await go(`/api/connectors/slack/callback?code=c3&state=${state}`, back.GET), /connect=slack/);
      assert.match(await go(`/api/connectors/slack/callback?code=c4&state=${state}`, back.GET), /connect=failed/, "single use");
      assert.deepEqual(exchanged, ["c3"]);
      assert.equal((await C.activeConnection(w.A.id, "slack"))?.externalId, "T2");
    });
  } finally {
    await slack.close();
    await db.delete(connections).where(inArray(connections.workspaceId, [w.A.id, w.B.id]));
    await w.cleanup();
  }
});
