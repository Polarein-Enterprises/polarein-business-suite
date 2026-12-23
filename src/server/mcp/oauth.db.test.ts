/*
 * 7.7 SN-12 OAuth server against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/mcp/oauth.db.test.ts). Workspace "ZZ oauth", purged at the end. No network.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq, gt, inArray, isNotNull } from "drizzle-orm";
import { auditLog, mcpGrants, mcpOauthClients, oauthConsents, platformSettings, users, workspaces } from "../db/schema";
import { purgeAuditLog } from "../test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
req.cache[req.resolve("server-only")] = { id: "so", filename: "so", loaded: true, exports: {} } as never;
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;

const verifier = () => randomBytes(32).toString("base64url");
const challenge = (v: string) => createHash("sha256").update(v).digest("base64url");
const codeFrom = (url: string) => new URL(url).searchParams.get("code")!;

test("OAuth server: PKCE, code and refresh reuse, guests, switches, consent binding, redirects", { skip, timeout: 90_000 }, async () => {
  const { db } = load<typeof import("../db/index")>("db/index");
  const o = load<typeof import("./oauth")>("mcp/oauth");
  const { registerClient } = load<typeof import("./register")>("mcp/register");
  const { listGrants, disconnectGrant } = load<typeof import("./grants")>("mcp/grants");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ oauth" }).returning();
  const [other] = await db.insert(workspaces).values({ name: "ZZ oauth other" }).returning();
  const clientIds: string[] = [];
  try {
    const tag = Date.now();
    const person = (w: string, name: string, role: "owner" | "admin" | "member" | "guest") => db.insert(users).values({ workspaceId: w, email: `${name.replace(/\W/g, "")}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const ann = await person(ws.id, "ZZ Ann", "member");
    const bob = await person(ws.id, "ZZ Bob", "member");
    const admin = await person(ws.id, "ZZ Admin", "admin");
    const guest = await person(ws.id, "ZZ Guest", "guest");
    const REDIRECT = "https://claude.example/cb";
    const flags = (mcpEnabled: boolean, mcpAllowWrite = true) => db.insert(platformSettings).values({ workspaceId: ws.id, mcpEnabled, mcpAllowWrite }).onConflictDoUpdate({ target: platformSettings.workspaceId, set: { mcpEnabled, mcpAllowWrite } });

    // Discovery documents: APP_URL is the issuer; S256 only, public clients only.
    const md = o.authServerMetadata("https://pbs.example");
    assert.equal(md.issuer, "https://pbs.example");
    assert.deepEqual(md.code_challenge_methods_supported, ["S256"]);
    assert.deepEqual(md.token_endpoint_auth_methods_supported, ["none"]);
    assert.equal(o.resourceMetadata("https://pbs.example").resource, "https://pbs.example/mcp");
    assert.equal(o.oauthOrigin("evil.example"), process.env.APP_URL ? process.env.APP_URL.replace(/\/+$/, "") : null, "Host header never picks the issuer");

    // Registration: public clients, redirect rules, rate limit.
    const ip = `ZZ-${tag}`;
    const bad = await registerClient({ client_name: "x", redirect_uris: ["http://evil.example/cb"] }, ip);
    assert.equal(bad.status, 400);
    assert.equal((await registerClient({ client_name: "x", redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" }, ip)).status, 400);
    const reg = await registerClient({ client_name: "ZZ Claude", redirect_uris: [REDIRECT] }, ip);
    assert.equal(reg.status, 201);
    const clientId = (reg.body as { client_id: string }).client_id;
    clientIds.push(clientId);
    assert.match(clientId, /^mcpc_/);
    assert.equal(reg.body.token_endpoint_auth_method, "none");
    let last = 0;
    for (let i = 0; i < 20; i++) last = (await registerClient({ client_name: "x" }, ip)).status;
    assert.equal(last, 429, "rate limited");

    const resource = "https://pbs.example/mcp";
    const start = (user: typeof ann, v: string, over: Partial<{ clientId: string; redirectUri: string }> = {}) =>
      o.beginConsent(user as never, { clientId, redirectUri: REDIRECT, codeChallenge: challenge(v), state: "st", resource, ...over });
    const authorize = async (user: typeof ann, v: string, write = true) => {
      const c = await start(user, v);
      assert.ok(c.ok);
      const d = await o.decideConsent(user as never, { consentId: c.consentId, approve: true, write }, "https://pbs.example");
      assert.ok(d.ok);
      assert.equal(new URL(d.redirectTo).searchParams.get("state"), "st");
      return codeFrom(d.redirectTo);
    };
    const tokenForm = (f: Record<string, string>) => new URLSearchParams({ client_id: clientId, ...f });

    // MCP off (the default): nothing is issued.
    assert.deepEqual(await start(ann, verifier()), { ok: false, reason: "off" });
    assert.equal((await db.select().from(oauthConsents).where(eq(oauthConsents.workspaceId, ws.id))).length, 0);
    await flags(true);

    // No redirect on a bad client or redirect_uri; a guest is refused.
    assert.deepEqual(await start(ann, verifier(), { redirectUri: REDIRECT + "/" }), { ok: false, reason: "client" });
    assert.deepEqual(await start(ann, verifier(), { clientId: "mcpc_nope" }), { ok: false, reason: "client" });
    assert.deepEqual(await start(guest, verifier()), { ok: false, reason: "guest" });

    // Happy path with PKCE.
    const v1 = verifier();
    const code1 = await authorize(ann, v1);
    const [pending] = await db.select().from(mcpGrants).where(eq(mcpGrants.userId, ann.id));
    assert.equal(pending.status, "pending");
    assert.notEqual(pending.codeHash, code1, "code stored hashed");
    // Wrong verifier, wrong redirect, wrong client: refused, and the code still works afterwards.
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: code1, code_verifier: verifier(), redirect_uri: REDIRECT }), ip)).body.error, "invalid_grant");
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: code1, code_verifier: v1, redirect_uri: REDIRECT + "x" }), ip)).body.error, "invalid_grant");
    const t1 = await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: code1, code_verifier: v1, redirect_uri: REDIRECT, resource }), ip);
    assert.equal(t1.status, 200);
    const b1 = t1.body as { access_token: string; refresh_token: string; scope: string; expires_in: number };
    assert.match(b1.access_token, /^plm_/);
    assert.equal(b1.scope, "read write");
    assert.equal(b1.expires_in, 3600);
    const [g1] = await db.select().from(mcpGrants).where(eq(mcpGrants.id, pending.id));
    assert.equal(g1.status, "active");
    assert.notEqual(g1.accessHash, b1.access_token);
    assert.equal(g1.accessHash, createHash("sha256").update(b1.access_token).digest("hex"));

    // Code reuse revokes the grant and its tokens.
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: code1, code_verifier: v1, redirect_uri: REDIRECT }), ip)).body.error, "invalid_grant");
    const [g1b] = await db.select().from(mcpGrants).where(eq(mcpGrants.id, pending.id));
    assert.equal(g1b.status, "revoked");
    assert.equal(g1b.revokeReason, "token_reuse");
    assert.equal(g1b.accessHash, null);
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: b1.refresh_token }), ip)).body.error, "invalid_grant");

    // Refresh rotation; reuse of the old one revokes the grant.
    const v2 = verifier();
    const code2 = await authorize(ann, v2);
    const t2 = (await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: code2, code_verifier: v2, redirect_uri: REDIRECT }), ip)).body as { refresh_token: string };
    const r1 = await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: t2.refresh_token }), ip);
    assert.equal(r1.status, 200);
    const rt2 = (r1.body as { refresh_token: string }).refresh_token;
    assert.notEqual(rt2, t2.refresh_token);
    const wrongClient = await registerClient({ client_name: "ZZ other app", redirect_uris: ["https://other.example/cb"] }, ip + "b");
    clientIds.push((wrongClient.body as { client_id: string }).client_id);
    assert.equal((await o.exchangeToken(new URLSearchParams({ client_id: (wrongClient.body as { client_id: string }).client_id, grant_type: "refresh_token", refresh_token: rt2 }), ip)).body.error, "invalid_grant", "another client can't use it");
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: t2.refresh_token }), ip)).body.error, "invalid_grant", "old refresh token reused");
    const dead = await db.select().from(mcpGrants).where(eq(mcpGrants.userId, ann.id));
    assert.ok(dead.every((g) => g.status === "revoked"));
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: rt2 }), ip)).body.error, "invalid_grant", "the new one died with the grant");
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "password" }), ip)).body.error, "unsupported_grant_type");
    assert.equal((await o.exchangeToken(new URLSearchParams({ grant_type: "refresh_token", client_id: "mcpc_nope", refresh_token: "x" }), ip)).status, 401);

    // Consent: one use, same person only, expires.
    const cs = await start(ann, verifier());
    assert.ok(cs.ok);
    assert.deepEqual(await o.decideConsent(bob as never, { consentId: cs.consentId, approve: true, write: false }, null), { ok: false, reason: "consent" }, "another person can't use it");
    const denied = await o.decideConsent(ann as never, { consentId: cs.consentId, approve: false, write: false }, null);
    assert.ok(denied.ok);
    assert.equal(new URL(denied.redirectTo).searchParams.get("error"), "access_denied");
    assert.deepEqual(await o.decideConsent(ann as never, { consentId: cs.consentId, approve: true, write: false }, null), { ok: false, reason: "consent" }, "single use");
    const ce = await start(ann, verifier());
    assert.ok(ce.ok);
    await db.update(oauthConsents).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthConsents.id, ce.consentId));
    assert.deepEqual(await o.decideConsent(ann as never, { consentId: ce.consentId, approve: true, write: false }, null), { ok: false, reason: "consent" }, "expired");
    // A guest who got a consent row some other way can't finish it.
    const [gc] = await db.insert(oauthConsents).values({ workspaceId: ws.id, userId: guest.id, clientId, redirectUri: REDIRECT, codeChallenge: challenge(verifier()) }).returning();
    assert.deepEqual(await o.decideConsent(guest as never, { consentId: gc.id, approve: true, write: true }, null), { ok: false, reason: "guest" });
    assert.equal((await db.select().from(mcpGrants).where(eq(mcpGrants.userId, guest.id))).length, 0);

    // Write scope is granted only when the organisation allows it.
    await flags(true, false);
    const v3 = verifier();
    const t3 = await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: await authorize(bob, v3, true), code_verifier: v3, redirect_uri: REDIRECT }), ip);
    assert.equal(t3.body.scope, "read");
    await flags(true, true);

    // Grants screens: own, admin, other member refused, guest refused; audit lines written.
    const mine = await listGrants(bob as never, "mine");
    assert.equal(mine.length, 1);
    assert.equal(mine[0].clientName, "ZZ Claude");
    assert.ok(!("accessHash" in mine[0]));
    await assert.rejects(listGrants(bob as never, "all"), { code: "FORBIDDEN" });
    await assert.rejects(listGrants(guest as never), { code: "FORBIDDEN" });
    assert.equal((await listGrants(admin as never, "all")).length, 1);
    await assert.rejects(disconnectGrant(ann as never, mine[0].id), { code: "NOT_FOUND" });
    await disconnectGrant(admin as never, mine[0].id);
    assert.equal((await listGrants(admin as never, "all")).length, 0);
    const audits = await db.select().from(auditLog).where(eq(auditLog.workspaceId, ws.id));
    assert.ok(audits.some((a) => a.action === "mcp.grant.create"));
    assert.ok(audits.some((a) => a.action === "mcp.grant.revoke" && (a.detail as { reason?: string }).reason === "admin"));
    assert.ok(!JSON.stringify(audits).includes(b1.access_token));
    // Another organisation's admin can't see or disconnect it.
    const foreign = await person(other.id, "ZZ Foreign", "owner");
    assert.equal((await listGrants(foreign as never, "all")).length, 0);

    // Revoke endpoint: the right client revokes; a wrong client or garbage changes nothing and never errors.
    const v4 = verifier();
    const t4 = (await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: await authorize(ann, v4), code_verifier: v4, redirect_uri: REDIRECT }), ip)).body as { access_token: string; refresh_token: string };
    await o.revokeToken(t4.access_token, (wrongClient.body as { client_id: string }).client_id);
    await o.revokeToken("garbage", clientId);
    assert.equal((await listGrants(ann as never)).length, 1);
    await o.revokeToken(t4.refresh_token, clientId);
    assert.equal((await listGrants(ann as never)).length, 0);

    // Turning the connector off stops refresh and revokes.
    // A replayed code with a wrong verifier is refused and revokes nothing; only the holder of the verifier can burn the grant.
    const v6 = verifier();
    const code6 = await authorize(ann, v6);
    const ok6 = (await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: code6, code_verifier: v6, redirect_uri: REDIRECT }), ip)).body as { access_token: string };
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: code6, code_verifier: verifier(), redirect_uri: REDIRECT }), ip)).body.error, "invalid_grant");
    const [g6] = await db.select().from(mcpGrants).where(eq(mcpGrants.accessHash, createHash("sha256").update(ok6.access_token).digest("hex")));
    assert.equal(g6.status, "active", "a stranger's replay does not revoke the grant");
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: code6, code_verifier: v6, redirect_uri: REDIRECT }), ip)).body.error, "invalid_grant");
    assert.equal((await db.select().from(mcpGrants).where(eq(mcpGrants.id, g6.id)))[0].status, "revoked", "the real verifier replayed is reuse");

    // Nobody can lock connectors out: with no known address (no trusted proxy) a flood of bad calls leaves a working client and new registrations alone.
    for (let i = 0; i < 70; i++) await o.exchangeToken(new URLSearchParams({ grant_type: "refresh_token", client_id: `mcpc_unknown${i}`, refresh_token: "x" }), null);
    for (let i = 0; i < 70; i++) await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: "nope" }), null);
    const v7 = verifier();
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: await authorize(ann, v7), code_verifier: v7, redirect_uri: REDIRECT }), null)).status, 200, "a valid exchange still works after the flood");
    for (let i = 0; i < 25; i++) {
      const r = await registerClient({ client_name: "ZZ anon", redirect_uris: [REDIRECT] }, null);
      assert.equal(r.status, 201, `registration ${i} with no known address`);
      clientIds.push((r.body as { client_id: string }).client_id);
    }
    // With a known address, failures are capped per address (and per client): the 31st failed call is 429.
    const ipF = `ZZ-fail-${tag}`;
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) statuses.push((await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: "nope" }), ipF)).status);
    assert.equal(statuses[0], 400);
    assert.equal(statuses[31], 429);
    assert.notEqual((await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: "nope" }), `ZZ-other-${tag}`)).status, 429, "another address is not affected");

    // However often it is refreshed, a grant ends 180 days after sign-in.
    const vCap = verifier();
    const tCap = (await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: await authorize(ann, vCap), code_verifier: vCap, redirect_uri: REDIRECT }), ip)).body as { refresh_token: string };
    const live = and(eq(mcpGrants.userId, ann.id), eq(mcpGrants.status, "active"));
    const age = (days: number) => db.update(mcpGrants).set({ createdAt: new Date(Date.now() - days * 86_400_000) }).where(live);
    await age(170);
    const late = (await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: tCap.refresh_token }), ip)).body as { refresh_token: string };
    const [g180] = await db.select().from(mcpGrants).where(and(live, gt(mcpGrants.createdAt, new Date(Date.now() - 171 * 86_400_000)), isNotNull(mcpGrants.prevRefreshHash)));
    assert.ok(g180.refreshExpiresAt!.getTime() <= g180.createdAt.getTime() + 180 * 86_400_000, "capped at 180 days");
    await age(181);
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: late.refresh_token }), ip)).body.error, "invalid_grant", "past 180 days");

    const v5 = verifier();
    const t5 = (await o.exchangeToken(tokenForm({ grant_type: "authorization_code", code: await authorize(ann, v5), code_verifier: v5, redirect_uri: REDIRECT }), ip)).body as { refresh_token: string };
    await flags(false);
    assert.equal((await o.exchangeToken(tokenForm({ grant_type: "refresh_token", refresh_token: t5.refresh_token }), ip)).body.error, "invalid_grant");
    const [g5] = await db.select().from(mcpGrants).where(eq(mcpGrants.userId, ann.id)).orderBy(mcpGrants.createdAt).then((r) => r.slice(-1));
    assert.equal(g5.revokeReason, "mcp_disabled");
  } finally {
    await db.delete(mcpGrants).where(eq(mcpGrants.workspaceId, ws.id));
    await db.delete(oauthConsents).where(eq(oauthConsents.workspaceId, ws.id));
    if (clientIds.length) await db.delete(mcpOauthClients).where(inArray(mcpOauthClients.clientId, clientIds));
    await purgeAuditLog(db, [ws.id, other.id]);
    for (const w of [ws.id, other.id]) {
      await db.delete(users).where(eq(users.workspaceId, w));
      await db.delete(workspaces).where(eq(workspaces.id, w));
    }
  }
});
