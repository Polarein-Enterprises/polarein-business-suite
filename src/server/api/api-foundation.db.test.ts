/*
 * 7.7 phase 9a: API tokens and foundation. Hash-only storage, the identical 401, owner checks, scopes, idempotency, rate limits, the call log,
 * withActor isolation and the unchanged cookie path. Own workspace "ZZ api-foundation", deleted at the end. No real mail, no network.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/api/api-foundation.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { apiCallLog, apiTokens, auditLog, pages, platformSettings, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";
import { purgeAuditLog } from "../test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
const jar: Record<string, string> = {};
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("next/headers", { cookies: async () => ({ get: (n: string) => (jar[n] === undefined ? undefined : { name: n, value: jar[n] }) }), headers: async () => new Headers() });
stub("next/navigation", { redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });

test("api foundation", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("../db/index")>("db/index");
  const T0 = load<typeof import("../api-token-actions")>("api-token-actions");
  // A token is created by an admin for themself; a test that wants a member's token reassigns it afterwards (as the app does).
  const T = { ...T0, createApiToken: async (input: Parameters<typeof T0.createApiToken>[0]) => {
    const { ownerId, ...rest } = input;
    const made = await T0.createApiToken(rest);
    try {
      if (ownerId) await T0.reassignApiToken(made.id, ownerId);
    } catch (e) {
      await T0.revokeApiToken(made.id); // a refused hand-over leaves no token behind
      throw e;
    }
    return made;
  } };
  const A = load<typeof import("./auth")>("api/auth");
  const Actor = load<typeof import("./actor")>("api/actor");
  const Idem = load<typeof import("./idempotency")>("api/idempotency");
  const Scope = load<typeof import("./scope-check")>("api/scope-check");
  const Log = load<typeof import("./call-log")>("api/call-log");
  const Cons = load<typeof import("./consumers")>("api/consumers");
  const Purge = (await import("../../../server/api-purge")) as typeof import("../../../server/api-purge");
  const S = load<typeof import("../session")>("session");
  const { hashToken } = await import("../../lib/api/token");
  const postgres = (await import("postgres")).default;
  const rawSql = postgres(process.env.DATABASE_URL!, { max: 2 });

  const saved = { ...process.env };
  const [W] = await db.insert(workspaces).values({ name: "ZZ api-foundation" }).returning();
  const tag = Date.now();
  const person = (name: string, role: "owner" | "admin" | "member" | "guest") => db.insert(users).values({ workspaceId: W.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
  const as = (u: { email: string }) => Object.assign(process.env, { PBS_DEV_AUTOLOGIN: "1", PBS_DEV_USER_EMAIL: u.email });
  let n = 0;
  const call = (token: string | null, ip = `10.9.${tag % 250}.${++n % 250}`) =>
    new Request("http://localhost/api/v1/me", { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "x-forwarded-for": ip } });
  const bad = { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "That token isn't valid.", field: null } } };
  const refusal = (r: Awaited<ReturnType<typeof A.authenticateApiRequest>>) => (r.ok ? "ok" : { status: r.status, body: r.body });
  try {
    process.env.TRUST_PROXY = "true";
    delete process.env.PBS_PLAIN_HTTP;
    const root = await person("root", "owner");
    const adm = await person("adm", "admin");
    const mem = await person("mem", "member");
    const mem2 = await person("mem2", "member");
    const gst = await person("gst", "guest");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: W.id, name: `ZZ api ${tag}`, visibility: "open", createdBy: root.id }).returning();
    await db.insert(teamspaceMembers).values([adm, mem, mem2].map((u, i) => ({ teamspaceId: ts.id, userId: u.id, sidebarPosition: `a${i}` })));
    const [tbl] = await db.insert(pages).values({ workspaceId: W.id, teamspaceId: ts.id, title: "ZZ api table", kind: "database", position: "a0", createdBy: root.id }).returning();
    const [row] = await db.insert(pages).values({ workspaceId: W.id, teamspaceId: ts.id, parentId: tbl.id, title: "ZZ api row", kind: "page", position: "a0", createdBy: root.id }).returning();
    const [other] = await db.insert(pages).values({ workspaceId: W.id, teamspaceId: ts.id, title: "ZZ api other table", kind: "database", position: "a0", createdBy: root.id }).returning();

    // ---- create: secret once, hash only; members and guests can't manage tokens ----
    as(mem);
    await assert.rejects(() => T.listApiTokens(), /Only owners and admins/);
    await assert.rejects(() => T.createApiToken({ name: "x", mode: "read", scopes: [{ type: "table", id: tbl.id }] }), /Only owners and admins/);
    as(adm);
    const made = await T.createApiToken({ name: "Website sync", description: "d", mode: "write", scopes: [{ type: "table", id: tbl.id }], ownerId: mem.id });
    assert.match(made.token, /^plb_[A-Za-z0-9_-]{43}$/);
    const [stored] = await db.select().from(apiTokens).where(eq(apiTokens.id, made.id));
    assert.equal(stored.tokenHash, hashToken(made.token));
    assert.equal(stored.tokenPrefix, made.token.slice(4, 12));
    assert.equal(JSON.stringify(stored).includes(made.token), false, "no column holds the secret");
    assert.equal(stored.expiresAt && Math.round((stored.expiresAt.getTime() - Date.now()) / 86_400_000), 90, "default expiry from the platform settings");
    const listed = await T.listApiTokens();
    assert.equal(JSON.stringify(listed).includes(made.token), false);
    assert.equal(JSON.stringify(listed).includes(stored.tokenHash), false, "list never shows the hash");
    assert.deepEqual(listed[0].scopes, [{ type: "table", id: tbl.id, label: "ZZ api table" }]);
    await assert.rejects(() => T.createApiToken({ name: "website SYNC", mode: "read", scopes: [{ type: "table", id: tbl.id }] }), /already exists/);
    await assert.rejects(() => T.createApiToken({ name: "g", mode: "read", scopes: [{ type: "table", id: tbl.id }], ownerId: gst.id }), /guest can't own/);
    await assert.rejects(() => T.createApiToken({ name: "g2", mode: "read", scopes: [] }), /at least one/);
    await assert.rejects(() => T.createApiToken({ name: "g3", mode: "read", scopes: [{ type: "table", id: row.id }] }), /wasn't found/, "a row is not a table");
    await assert.rejects(() => T.createApiToken({ name: "g4", mode: "read", rateLimitPerMin: 5, scopes: [{ type: "table", id: tbl.id }] }), /10|greater/i);
    const audits = await db.select().from(auditLog).where(eq(auditLog.workspaceId, W.id));
    assert.equal(audits.some((a) => a.action === "api_token.created" && a.targetLabel === "Website sync"), true);
    assert.equal(JSON.stringify(audits).includes(made.token), false, "no secret in the admin log");

    // ---- authentication ----
    const ok = await A.authenticateApiRequest(call(made.token));
    assert.ok(ok.ok);
    if (ok.ok) {
      assert.equal(ok.actor.id, mem.id);
      assert.deepEqual(ok.token.scopes, [{ type: "table", id: tbl.id }]);
      assert.equal(ok.token.mode, "write");
    }
    const [used] = await db.select().from(apiTokens).where(eq(apiTokens.id, made.id));
    assert.ok(used.lastUsedAt && used.useCount === 1);
    const admOwned = await T.createApiToken({ name: "Admin owned", mode: "read", scopes: [{ type: "teamspace", id: ts.id }] });
    const a2 = await A.authenticateApiRequest(call(admOwned.token));
    assert.ok(a2.ok && a2.actor.role === "member", "an admin's token runs as Member (Q13)");

    // identical answers
    const revoked = await T.createApiToken({ name: "To revoke", mode: "read", scopes: [{ type: "table", id: tbl.id }] });
    const paused = await T.createApiToken({ name: "To pause", mode: "read", scopes: [{ type: "table", id: tbl.id }] });
    const expired = await T.createApiToken({ name: "To expire", mode: "read", scopes: [{ type: "table", id: tbl.id }] });
    await T.revokeApiToken(revoked.id);
    await db.update(apiTokens).set({ status: "paused" }).where(eq(apiTokens.id, paused.id));
    await db.update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiTokens.id, expired.id));
    const answers = [
      await A.authenticateApiRequest(call(null)),
      await A.authenticateApiRequest(call("plb_" + "A".repeat(43))),
      await A.authenticateApiRequest(call("plb_short")),
      await A.authenticateApiRequest(call(revoked.token)),
      await A.authenticateApiRequest(call(paused.token)),
      await A.authenticateApiRequest(call(expired.token)),
    ].map(refusal);
    for (const a of answers) assert.deepEqual(a, bad);
    await db.insert(platformSettings).values({ workspaceId: W.id, apiEnabled: false });
    assert.deepEqual(refusal(await A.authenticateApiRequest(call(made.token))), bad, "API off looks the same");
    await db.update(platformSettings).set({ apiEnabled: true }).where(eq(platformSettings.workspaceId, W.id));
    assert.ok((await A.authenticateApiRequest(call(made.token))).ok);
    assert.equal((await db.select().from(auditLog).where(eq(auditLog.workspaceId, W.id))).some((x) => x.action === "api_token.revoked"), true);

    // ---- owner leaves: refused at once, paused, reassign resumes; a guest owner can't work either ----
    const leaving = await T.createApiToken({ name: "Leaver", mode: "read", scopes: [{ type: "table", id: tbl.id }], ownerId: mem2.id });
    assert.ok((await A.authenticateApiRequest(call(leaving.token))).ok);
    await db.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, mem2.id));
    assert.deepEqual(refusal(await A.authenticateApiRequest(call(leaving.token))), bad);
    const [lp] = await db.select().from(apiTokens).where(eq(apiTokens.id, leaving.id));
    assert.equal(lp.status, "paused");
    assert.ok((await db.select().from(auditLog).where(eq(auditLog.workspaceId, W.id))).some((x) => x.action === "api_token.paused" && x.targetLabel === "Leaver"));
    await assert.rejects(() => T.reassignApiToken(leaving.id, gst.id), /guest can't own/);
    await assert.rejects(() => T.reassignApiToken(leaving.id, mem2.id), /isn't an active member/);
    await T.reassignApiToken(leaving.id, mem.id);
    assert.ok((await A.authenticateApiRequest(call(leaving.token))).ok, "reassigned and active again");
    // demoted to guest behind the app's back
    await db.update(users).set({ role: "guest" }).where(eq(users.id, mem.id));
    assert.deepEqual(refusal(await A.authenticateApiRequest(call(leaving.token))), bad);
    assert.deepEqual(refusal(await A.authenticateApiRequest(call(made.token))), bad);
    await db.update(users).set({ role: "member" }).where(eq(users.id, mem.id));
    await T.reassignApiToken(made.id, mem.id);
    await T.reassignApiToken(leaving.id, mem.id);
    // the purge loop's sweep does the same pausing
    await db.update(users).set({ active: false }).where(eq(users.id, mem.id));
    const swept = await Purge.purgeApi(rawSql as never);
    assert.ok(swept.paused >= 2);
    await db.update(users).set({ active: true }).where(eq(users.id, mem.id));
    await T.reassignApiToken(made.id, mem.id);
    await T.reassignApiToken(leaving.id, mem.id);

    // ---- who may hold one: an admin makes tokens for themself; every scope must be openable by the admin and the owner ----
    as(adm);
    await assert.rejects(() => T0.createApiToken({ name: "For someone", mode: "read", scopes: [{ type: "table", id: tbl.id }], ownerId: mem.id }), /only create a token for yourself/);
    const [lonely] = await db.insert(teamspaces).values({ workspaceId: W.id, name: `ZZ lonely ${tag}`, visibility: "private", createdBy: root.id }).returning();
    const [lonelyTable] = await db.insert(pages).values({ workspaceId: W.id, teamspaceId: lonely.id, title: "ZZ lonely table", kind: "database", position: "a0", createdBy: root.id }).returning();
    await assert.rejects(() => T0.createApiToken({ name: "Not mine ts", mode: "read", scopes: [{ type: "teamspace", id: lonely.id }] }), /wasn't found/, "a teamspace the admin isn't in");
    await assert.rejects(() => T0.createApiToken({ name: "Not mine table", mode: "read", scopes: [{ type: "table", id: lonelyTable.id }] }), /wasn't found/, "a table the admin can't open");
    await db.insert(teamspaceMembers).values({ teamspaceId: lonely.id, userId: adm.id, sidebarPosition: "a9" });
    const both = await T0.createApiToken({ name: "Lonely", mode: "read", scopes: [{ type: "teamspace", id: lonely.id }, { type: "table", id: lonelyTable.id }] });
    await assert.rejects(() => T0.reassignApiToken(both.id, mem.id), /wasn't found/, "the new owner can't open the scope");
    await assert.rejects(() => T0.updateApiToken(made.id, { scopes: [{ type: "table", id: lonelyTable.id }] }), /wasn't found/, "the token's owner can't open the new scope");
    await T0.revokeApiToken(both.id); // revoking stays open to admins

    // ---- edit ----
    await T.updateApiToken(made.id, { mode: "read", rateLimitPerMin: 200, scopes: [{ type: "table", id: tbl.id }, { type: "teamspace", id: ts.id }] });
    const upd = await A.authenticateApiRequest(call(made.token));
    assert.ok(upd.ok && upd.token.mode === "read" && upd.token.rateLimitPerMin === 200 && upd.token.scopes.length === 2);
    await assert.rejects(() => T.updateApiToken(revoked.id, { name: "z" }), /revoked/);
    await T.updateApiToken(made.id, { mode: "write", scopes: [{ type: "table", id: tbl.id }] });

    // ---- scope check ----
    const tk = (mode: "read" | "write", scopes = [{ type: "table" as const, id: tbl.id }]) => ({ mode, scopes });
    assert.equal(Scope.checkScope(tk("write"), "createRow", { tableId: tbl.id }), null, "a write token may write inside its table");
    assert.equal(Scope.checkScope(tk("read"), "createRow", { tableId: tbl.id })?.body.error.code, "FORBIDDEN");
    assert.equal(Scope.checkScope(tk("write"), "createRow", { tableId: other.id })?.body.error.code, "NOT_FOUND");
    assert.equal(Scope.checkScope(tk("write"), "renameTable", { tableId: tbl.id })?.body.error.code, "NOT_FOUND", "unknown operation");
    assert.equal(Scope.checkScope(tk("read", []), "me")?.status, 404, "no scope reaches nothing");
    assert.deepEqual(await Scope.targetOf(W.id, row.id), { tableId: tbl.id, teamspaceId: ts.id });
    assert.deepEqual(await Scope.targetOf(W.id, tbl.id), { tableId: tbl.id, teamspaceId: ts.id });

    // ---- idempotency ----
    const k = `key-${tag}-1`;
    assert.deepEqual(await Idem.startIdempotent(made.id, k, "fp1"), { kind: "new" });
    assert.deepEqual(await Idem.startIdempotent(made.id, k, "fp1"), { kind: "running" }, "a concurrent repeat sees running");
    assert.deepEqual(await Idem.startIdempotent(made.id, k, "other"), { kind: "mismatch" });
    await Idem.finishIdempotent(made.id, k, 201, { id: "r1" });
    assert.deepEqual(await Idem.startIdempotent(made.id, k, "fp1"), { kind: "replay", status: 201, body: { id: "r1" } });
    assert.deepEqual(await Idem.startIdempotent(made.id, k, "other"), { kind: "mismatch" }, "mismatch even after it finished");
    assert.deepEqual(await Idem.startIdempotent(leaving.id, k, "fp1"), { kind: "new" }, "keys are per token");
    await Idem.abandonIdempotent(leaving.id, k);
    assert.deepEqual(await Idem.startIdempotent(leaving.id, k, "fp1"), { kind: "new" });
    await rawSql`update api_idempotency set created_at = now() - interval '25 hours' where token_id = ${made.id}`;
    assert.deepEqual(await Idem.startIdempotent(made.id, k, "fresh"), { kind: "new" }, "answers older than 24 hours are forgotten");
    const racers = await Promise.all([1, 2, 3, 4].map(() => Idem.startIdempotent(made.id, `race-${tag}`, "fp")));
    assert.equal(racers.filter((r) => r.kind === "new").length, 1, "exactly one concurrent caller runs the write");

    // ---- call log ----
    await Log.logApiCall({ workspaceId: W.id, tokenId: made.id, userId: mem.id, operation: "createRow", method: "POST", path: `/api/v1/tables/${tbl.id}/rows?secret=1`, statusCode: 201, isWrite: true, targetType: "row", targetIds: [row.id], idempotencyKey: `log-${tag}`, resultRef: { rowId: row.id } });
    const [lg] = await db.select().from(apiCallLog).where(eq(apiCallLog.idempotencyKey, `log-${tag}`));
    assert.equal(lg.path, `/api/v1/tables/${tbl.id}/rows`, "no query string");
    assert.equal(lg.isWrite, true);
    assert.deepEqual(Object.keys(lg).filter((c) => /body|header|arguments|cell/i.test(c)), [], "no column can hold a body");
    assert.ok((await db.select().from(apiCallLog).where(eq(apiCallLog.workspaceId, W.id))).some((l) => l.errorCode === "REVOKED"), "a refused call with a known token is logged");
    await rawSql`update api_call_log set created_at = now() - interval '91 days' where id = ${lg.id}`;
    assert.ok((await Purge.purgeApi(rawSql as never)).calls >= 1);
    assert.equal((await db.select().from(apiCallLog).where(eq(apiCallLog.id, lg.id))).length, 0, "90-day purge");

    // ---- consumers and attribution ----
    assert.deepEqual((await Cons.listApiConsumersForTable(W.id, tbl.id)).map((c) => c.name).sort(), ["Admin owned", "Leaver", "To expire", "To pause", "Website sync"], "table scopes and the teamspace scope; revoked ones are left out");
    assert.deepEqual((await Cons.listApiConsumersForTable(W.id, other.id)).map((c) => c.name), ["Admin owned"], "only the teamspace-wide token reaches the other table");
    // page_origins_source still allows only meeting and form until 9b's migration adds 'api' (reported); skip this assertion until then.
    const [{ ok: apiAllowed }] = await rawSql`select pg_get_constraintdef(oid) like '%''api''%' as ok from pg_constraint where conname = 'page_origins_source'`;
    if (apiAllowed) {
      await rawSql`insert into page_origins (page_id, source, source_id, created_on) values (${row.id}, 'api', ${made.id}, current_date)`;
      assert.deepEqual([...(await Cons.getApiAttribution([row.id, tbl.id]))], [[row.id, "API token: Website sync"]]);
    } else assert.deepEqual([...(await Cons.getApiAttribution([row.id]))], [], "no attribution without an origin row");

    // ---- rate limits ----
    const slow = await T.createApiToken({ name: "Slow", mode: "read", rateLimitPerMin: 10, scopes: [{ type: "table", id: tbl.id }] });
    let limited: Awaited<ReturnType<typeof A.authenticateApiRequest>> | null = null;
    for (let i = 0; i < 12; i++) {
      const r = await A.authenticateApiRequest(call(slow.token));
      if (!r.ok) { limited = r; break; }
    }
    assert.ok(limited && !limited.ok && limited.status === 429 && Number(limited.headers["Retry-After"]) >= 1 && limited.body.error.code === "RATE_LIMITED");
    const ip = `10.99.${tag % 250}.7`;
    let blocked = 0;
    for (let i = 0; i < 33; i++) { const r = await A.authenticateApiRequest(call("plb_" + "B".repeat(43), ip)); if (!r.ok && r.status === 429) blocked++; }
    const last = await A.authenticateApiRequest(call("plb_" + "B".repeat(43), ip));
    assert.ok(!last.ok && last.status === 429, "30 failed attempts a minute per address");
    assert.ok((await A.authenticateApiRequest(call(made.token, ip))).ok, "a valid token isn't locked out by another's guesses");
    assert.ok(blocked > 0);

    // ---- withActor: isolation and the unchanged cookie path ----
    as(root);
    assert.equal((await S.getCurrentUser()).id, root.id, "outside withActor: the cookie path");
    const user = (id: string) => db.select().from(users).where(eq(users.id, id)).then((r) => r[0]);
    const [uA, uB] = [await user(adm.id), await user(mem.id)];
    const seen = await Promise.all([
      Actor.withActor(uA, async () => { await new Promise((r) => setTimeout(r, 30)); return [(await S.getCurrentUser()).id, (await S.getSignedInUser())?.id]; }),
      Actor.withActor(uB, async () => { await new Promise((r) => setTimeout(r, 5)); return [(await S.getCurrentUser()).id, (await S.getSignedInUser())?.id]; }),
      (async () => { await new Promise((r) => setTimeout(r, 15)); return [(await S.getCurrentUser()).id, Actor.currentActor()]; })(),
    ]);
    assert.deepEqual(seen, [[adm.id, adm.id], [mem.id, mem.id], [root.id, null]]);
    assert.equal(Actor.currentActor(), null, "nothing leaks after the call");
    await Actor.withActor(uB, () => Promise.resolve());
    assert.equal((await S.getCurrentUser()).id, root.id);
    await assert.rejects(() => Actor.withActor(uB, async () => { throw new Error("boom"); }) as never, /boom/);
    assert.equal(Actor.currentActor(), null);
    // a token actor can't manage tokens (it runs as Member)
    await assert.rejects(() => Actor.withActor(A.actorFor(uA), () => T.listApiTokens()) as never, /Only owners and admins/, "a token can't manage tokens: its actor is a Member");
  } finally {
    Object.keys(process.env).forEach((k) => !(k in saved) && delete process.env[k]);
    Object.assign(process.env, saved);
    await rawSql.end().catch(() => {});
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, W.id))).map((r) => r.id);
    if (ids.length) await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, W.id));
    const pg = postgres(process.env.DATABASE_URL!, { max: 1 });
    const tokenIds = (await db.select({ id: apiTokens.id }).from(apiTokens).where(eq(apiTokens.workspaceId, W.id))).map((t) => t.id);
    if (tokenIds.length) await pg`delete from api_idempotency where token_id = any(${tokenIds})`;
    await pg`delete from page_origins where page_id in (select id from pages where workspace_id = ${W.id})`;
    await db.delete(apiCallLog).where(eq(apiCallLog.workspaceId, W.id));
    await db.delete(apiTokens).where(eq(apiTokens.workspaceId, W.id));
    await db.delete(platformSettings).where(eq(platformSettings.workspaceId, W.id));
    await db.delete(pages).where(eq(pages.workspaceId, W.id));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, W.id));
    await purgeAuditLog(db, [W.id]);
    await db.delete(users).where(eq(users.workspaceId, W.id));
    await db.delete(workspaces).where(inArray(workspaces.id, [W.id]));
    await pg.end();
  }
});
