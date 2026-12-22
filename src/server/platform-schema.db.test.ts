/*
 * 7.7 phase 0 schema against Postgres (skipped without DATABASE_URL; run alone with
 * pnpm exec tsx --env-file=.env --test src/server/platform-schema.db.test.ts). Own workspace "ZZ platform-schema", purged at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import {
  apiCallLog, apiIdempotency, apiTokenScopes, apiTokens, follows, mcpGrants, mcpOauthClients, notifications, oauthConsents,
  pages, platformSettings, pushSubscriptions, rowPersonState, searchDocuments, teamspaces, users, workspaces,
} from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const hash = (c: string) => c.repeat(64);

test("7.7 schema: defaults reproduce today, constraints, trigger, cascades", { skip, timeout: 60_000 }, async () => {
  const { db } = await import("./db");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ platform-schema" }).returning();
  const fails = async (fn: () => Promise<unknown>, re?: RegExp) => {
    await assert.rejects(fn(), (e: unknown) => {
      const c = (e as { cause?: { message?: string; constraint_name?: string } }).cause;
      return !re || re.test(`${(e as Error).message} ${c?.message ?? ""} ${c?.constraint_name ?? ""}`);
    });
  };
  const clientId = `zz-${crypto.randomUUID()}`;
  try {
    const [u] = await db.insert(users).values({ workspaceId: ws.id, email: "zz-ps@example.com", name: "ZZ" }).returning();
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: "ZZ ts", createdBy: u.id }).returning();
    const [pg] = await db.insert(pages).values({ workspaceId: ws.id, title: "ZZ p", ownerId: u.id, createdBy: u.id, position: "a0" } as never).returning();

    // notifications: an old-style insert leaves every new column null or at its default
    const [n] = await db.insert(notifications).values({ workspaceId: ws.id, userId: u.id, pageId: pg.id, kind: "mention", sourceId: `zz-${Date.now()}` }).returning();
    for (const k of ["category", "actorLabel", "groupKey", "reviewState", "deliveryState", "pushState", "pushAfter", "emailState", "emailDueAt"] as const) assert.equal(n[k], null, k);
    assert.deepEqual(n.params, {});
    assert.equal(n.groupCount, 1);
    assert.equal(n.isDirected, false);
    assert.ok(n.updatedAt);
    await fails(() => db.update(notifications).set({ category: "bogus" as never }).where(eq(notifications.id, n.id)), /category_check/);
    await fails(() => db.update(notifications).set({ pushState: "bogus" as never }).where(eq(notifications.id, n.id)), /push_state_check/);
    await fails(() => db.update(notifications).set({ emailState: "bogus" as never }).where(eq(notifications.id, n.id)), /email_state_check/);
    await fails(() => db.update(notifications).set({ reviewState: "bogus" as never }).where(eq(notifications.id, n.id)), /review_state_check/);
    await fails(() => db.update(notifications).set({ groupCount: 0 }).where(eq(notifications.id, n.id)), /group_count_check/);
    await db.update(notifications).set({ category: "mention", pushState: "pending", emailState: "pending" }).where(eq(notifications.id, n.id));

    // trigger: pg_notify with the person's id only, on insert and on read/archive changes
    const got: string[] = [];
    const { default: postgres } = await import("postgres");
    const listener = postgres(process.env.DATABASE_URL!, { max: 1 });
    await listener.listen("pbs_notify", (p) => got.push(p));
    await db.insert(notifications).values({ workspaceId: ws.id, userId: u.id, pageId: pg.id, kind: "mention", sourceId: `zz2-${Date.now()}` });
    await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.id, n.id));
    await db.update(notifications).set({ category: "update" }).where(eq(notifications.id, n.id)); // not a watched column
    await new Promise((r) => setTimeout(r, 400));
    await listener.end();
    assert.deepEqual(got, [u.id, u.id]);

    // search documents
    await db.insert(searchDocuments).values({ workspaceId: ws.id, entityType: "page", entityId: pg.id, title: "ZZ" });
    await fails(() => db.insert(searchDocuments).values({ workspaceId: ws.id, entityType: "page", entityId: pg.id }), /search_documents_entity/);
    await fails(() => db.insert(searchDocuments).values({ workspaceId: ws.id, entityType: "meeting" as never, entityId: crypto.randomUUID() }), /entity_type_check/);

    // follows, row_person_state: one per person and page; cascade on page delete
    await db.insert(follows).values({ workspaceId: ws.id, userId: u.id, pageId: pg.id });
    await fails(() => db.insert(follows).values({ workspaceId: ws.id, userId: u.id, pageId: pg.id }), /follows_user_page/);
    await fails(() => db.update(follows).set({ mode: "x" as never }).where(eq(follows.userId, u.id)), /mode_check/);
    await db.insert(rowPersonState).values({ pageId: pg.id, propId: crypto.randomUUID() });

    // settings defaults reproduce the plan
    const [st] = await db.insert(platformSettings).values({ workspaceId: ws.id }).returning();
    assert.deepEqual([st.apiEnabled, st.mcpEnabled, st.mcpAllowWrite, st.defaultTokenExpiryDays, st.defaultEmailDelayMinutes, st.emailEnabled], [true, false, true, 90, 30, true]);
    await fails(() => db.insert(platformSettings).values({ workspaceId: ws.id }), /unique/);

    // push subscriptions: https only, unique endpoint
    await fails(() => db.insert(pushSubscriptions).values({ workspaceId: ws.id, userId: u.id, endpoint: "http://push.example/x", p256dh: "k", authSealed: "a" }), /endpoint_check/);
    await db.insert(pushSubscriptions).values({ workspaceId: ws.id, userId: u.id, endpoint: "https://push.example/x", p256dh: "k", authSealed: "a" });
    await fails(() => db.insert(pushSubscriptions).values({ workspaceId: ws.id, userId: u.id, endpoint: "https://push.example/x", p256dh: "k", authSealed: "a" }), /endpoint_key|unique/);

    // api tokens
    const base = { workspaceId: ws.id, ownerId: u.id, createdBy: u.id, tokenPrefix: "pbs_abcd" };
    const [tok] = await db.insert(apiTokens).values({ ...base, name: "ZZ Tok", tokenHash: hash("a") }).returning();
    assert.deepEqual([tok.mode, tok.status, tok.rateLimitPerMin, tok.useCount], ["read", "active", 120, 0]);
    await fails(() => db.insert(apiTokens).values({ ...base, name: "zz tok", tokenHash: hash("b") }), /api_tokens_ws_name_live/);
    await fails(() => db.insert(apiTokens).values({ ...base, name: "ZZ Two", tokenHash: hash("a") }), /token_hash/);
    await fails(() => db.insert(apiTokens).values({ ...base, name: "ZZ Plain", tokenHash: "secret-in-clear" }), /token_hash_check/);
    await fails(() => db.insert(apiTokens).values({ ...base, name: "ZZ Rate", tokenHash: hash("c"), rateLimitPerMin: 5 }), /rate_limit/);
    await fails(() => db.insert(apiTokens).values({ ...base, name: "ZZ Bad", tokenHash: hash("d"), tokenPrefix: "bad prefix!" }), /prefix_check/);
    await db.update(apiTokens).set({ status: "revoked" }).where(eq(apiTokens.id, tok.id));
    await db.insert(apiTokens).values({ ...base, name: "ZZ Tok", tokenHash: hash("e") }); // name free again once revoked

    // scopes: exactly one target, unique per target
    await fails(() => db.insert(apiTokenScopes).values({ tokenId: tok.id, scopeType: "table" }), /scopes_check|check/);
    await fails(() => db.insert(apiTokenScopes).values({ tokenId: tok.id, scopeType: "table", tableId: pg.id, teamspaceId: ts.id }), /check/);
    await db.insert(apiTokenScopes).values({ tokenId: tok.id, scopeType: "table", tableId: pg.id });
    await fails(() => db.insert(apiTokenScopes).values({ tokenId: tok.id, scopeType: "table", tableId: pg.id }), /api_token_scopes_table/);
    await db.insert(apiTokenScopes).values({ tokenId: tok.id, scopeType: "teamspace", teamspaceId: ts.id });

    // MCP clients and grants
    await fails(() => db.insert(mcpOauthClients).values({ clientId, redirectUris: [] }), /redirect_uris/);
    await db.insert(mcpOauthClients).values({ clientId, redirectUris: ["https://claude.ai/cb"] });
    const gv = { workspaceId: ws.id, userId: u.id, clientId };
    const [g] = await db.insert(mcpGrants).values({ ...gv, codeHash: hash("1") }).returning();
    assert.deepEqual(g.scopes, ["read"]);
    assert.equal(g.status, "pending");
    await fails(() => db.insert(mcpGrants).values({ ...gv, codeHash: hash("1") }), /mcp_grants_code_hash/);
    await fails(() => db.insert(mcpGrants).values({ ...gv, scopes: ["write"] }), /scopes_check/);
    await fails(() => db.insert(mcpGrants).values({ ...gv, scopes: ["read", "admin"] as never }), /scopes_check/);
    await db.insert(mcpGrants).values({ ...gv, scopes: ["read", "write"], accessHash: hash("2"), refreshHash: hash("3") });
    await fails(() => db.insert(mcpGrants).values({ ...gv, refreshHash: hash("3") }), /mcp_grants_refresh_hash/);

    // consent: ten minute default
    const [c] = await db.insert(oauthConsents).values({ workspaceId: ws.id, userId: u.id, clientId, redirectUri: "https://claude.ai/cb", codeChallenge: "x" }).returning();
    const mins = (c.expiresAt.getTime() - c.createdAt.getTime()) / 60000;
    assert.ok(mins > 9.9 && mins < 10.1, String(mins));

    // call log and idempotency
    const ids = Array.from({ length: 51 }, () => crypto.randomUUID());
    await fails(() => db.insert(apiCallLog).values({ workspaceId: ws.id, source: "api", targetIds: ids }), /target_ids|check/);
    await fails(() => db.insert(apiCallLog).values({ workspaceId: ws.id, source: "web" as never }), /source_check/);
    await db.insert(apiCallLog).values({ workspaceId: ws.id, source: "api", tokenId: tok.id, idempotencyKey: "k1" });
    await fails(() => db.insert(apiCallLog).values({ workspaceId: ws.id, source: "api", tokenId: tok.id, idempotencyKey: "k1" }), /api_call_log_idem/);
    await db.insert(apiCallLog).values({ workspaceId: ws.id, source: "api", tokenId: tok.id }); // null keys never collide
    await db.insert(apiCallLog).values({ workspaceId: ws.id, source: "api", tokenId: tok.id });
    await db.insert(apiIdempotency).values({ tokenId: tok.id, key: "k1", fingerprint: hash("f") });
    await fails(() => db.insert(apiIdempotency).values({ tokenId: tok.id, key: "k1", fingerprint: hash("f") }), /pkey|unique/);

    // cascades: a page delete clears follows, person state and table scopes; a token delete clears scopes and replay keys, keeps the log
    await db.delete(pages).where(eq(pages.id, pg.id));
    assert.equal((await db.select().from(follows).where(eq(follows.userId, u.id))).length, 0);
    assert.equal((await db.select().from(rowPersonState).where(eq(rowPersonState.pageId, pg.id))).length, 0);
    assert.equal((await db.select().from(apiTokenScopes).where(eq(apiTokenScopes.tokenId, tok.id))).length, 1); // only the teamspace scope remains
    await db.delete(apiTokens).where(eq(apiTokens.id, tok.id));
    assert.equal((await db.select().from(apiTokenScopes).where(eq(apiTokenScopes.tokenId, tok.id))).length, 0);
    assert.equal((await db.select().from(apiIdempotency).where(eq(apiIdempotency.tokenId, tok.id))).length, 0);
    assert.equal((await db.select().from(apiCallLog).where(eq(apiCallLog.workspaceId, ws.id))).length, 3);
  } finally {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.delete(workspaces).where(eq(workspaces.id, ws.id)).catch(() => {});
    }).catch(() => {});
    // workspace cascade covers the new tables; the rest are removed explicitly
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`).catch(() => {});
    await db.execute(sql`delete from api_tokens where workspace_id = ${ws.id}`).catch(() => {});
    await db.execute(sql`delete from mcp_grants where workspace_id = ${ws.id}`).catch(() => {});
    await db.execute(sql`delete from oauth_consents where workspace_id = ${ws.id}`).catch(() => {});
    await db.execute(sql`delete from mcp_oauth_clients where client_id = ${clientId}`).catch(() => {});
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`).catch(() => {});
    await db.execute(sql`delete from teamspaces where workspace_id = ${ws.id}`).catch(() => {});
    await db.execute(sql`delete from users where workspace_id = ${ws.id}`).catch(() => {});
    await db.execute(sql`delete from workspaces where id = ${ws.id}`).catch((e) => console.error("cleanup", e));
  }
});
