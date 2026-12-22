/*
 * 7.5 phase 1 against Postgres: one refresh for parallel requests, the reconnect state and its notices, calendar cache kept on a
 * 401 or invalid_grant and wiped only by an explicit disconnect, no token in anything returned. Google is a stub fetch. Run:
 *   pnpm exec tsx --env-file=.env --test src/server/google/connection.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

async function setup() {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const integ = await import("../integrations");
  const tag = `zz-g1-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [u] = await db.insert(schema.users).values({ workspaceId: ws.id, email: `p-${tag}@example.com`, name: "Pat", role: "member" }).returning();
  await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: u.id, createdBy: u.id, position: "a0", title: "ZZ mine" });
  await integ.saveIntegration(ws.id, u.id, "google", { clientId: "cid.apps.example", clientSecret: "gsecret-value-0001" });
  const [conn] = await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: ["openid", "https://www.googleapis.com/auth/calendar"], accessSealed: seal("at-old"), refreshSealed: seal("rt-secret-1"), expiresAt: new Date(Date.now() - 1000), status: "connected" }).returning();
  const cleanup = async () => {
    await db.delete(schema.notifications).where(eq(schema.notifications.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.pages).where(eq(schema.pages.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(schema.integrationCredentials).where(eq(schema.integrationCredentials.workspaceId, ws.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  };
  return { db, schema, ws, u, conn, ctx: { workspaceId: ws.id, userId: u.id, email: u.email }, cleanup };
}
const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status });

test("two requests with an expired token cause one refresh call to Google", { skip, timeout: 60_000 }, async () => {
  const s = await setup();
  try {
    const { googleAccessToken } = await import("../meetings/platforms");
    let calls = 0;
    const f = (async () => { calls++; await new Promise((r) => setTimeout(r, 150)); return reply({ access_token: "at-new", expires_in: 3600 }); }) as unknown as typeof fetch;
    const [a, b, c] = await Promise.all([googleAccessToken(s.ctx, f), googleAccessToken(s.ctx, f), googleAccessToken(s.ctx, f)]);
    assert.deepEqual([a, b, c].map((x) => x.ok && x.token), ["at-new", "at-new", "at-new"]);
    assert.equal(calls, 1);
    const [row] = await s.db.select().from(s.schema.userConnections).where(eq(s.schema.userConnections.id, s.conn.id));
    assert.ok(row.lastUsedAt);
    assert.equal(row.status, "connected");
  } finally {
    await s.cleanup();
  }
});

test("invalid_grant marks the connection, notifies once, then at most once a week, and keeps the calendar cache", { skip, timeout: 60_000 }, async () => {
  const s = await setup();
  try {
    const { googleAccessToken } = await import("../meetings/platforms");
    const { markConnectionBroken } = await import("./connection");
    const { notifications, userConnections: uc, googleCalendars } = s.schema;
    const [cal] = await s.db.insert(googleCalendars).values({ workspaceId: s.ws.id, userId: s.u.id, connectionId: s.conn.id, googleId: "primary", name: "Pat", accessRole: "owner" }).returning();
    const f = (async () => reply({ error: "invalid_grant" }, 400)) as unknown as typeof fetch;
    const r = await googleAccessToken(s.ctx, f);
    assert.equal(r.ok, false);
    const [c1] = await s.db.select().from(uc).where(eq(uc.id, s.conn.id));
    assert.equal(c1.status, "expired");
    assert.equal(c1.lastErrorCode, "invalid_grant");
    assert.ok(c1.lastErrorAt && c1.reconnectNotifiedAt);
    const count = async () => (await s.db.select().from(notifications).where(eq(notifications.userId, s.u.id))).length;
    assert.equal(await count(), 1);
    await markConnectionBroken({ userId: s.u.id }, "unauthorized"); // a second failure the same day
    assert.equal(await count(), 1);
    await markConnectionBroken({ connectionId: s.conn.id }, "unauthorized", new Date(Date.now() + 8 * 24 * 3600_000)); // a week on, still broken
    assert.equal(await count(), 2);
    // The calendar cache is still there: only an explicit disconnect removes it.
    assert.equal((await s.db.select().from(googleCalendars).where(eq(googleCalendars.id, cal.id))).length, 1);
  } finally {
    await s.cleanup();
  }
});

test("a 401 from Calendar that one refresh fixes keeps the connection and the calendar cache", { skip, timeout: 60_000 }, async () => {
  const s = await setup();
  try {
    const { calendarFetch } = await import("../calendar/google");
    const { googleCalendars, userConnections: uc } = s.schema;
    await s.db.insert(googleCalendars).values({ workspaceId: s.ws.id, userId: s.u.id, connectionId: s.conn.id, googleId: "primary", name: "Pat", accessRole: "owner" });
    let cal = 0;
    const f = (async (url: string | URL) => {
      if (String(url).includes("oauth2.googleapis.com/token")) return reply({ access_token: "at-new", expires_in: 3600 });
      cal++;
      return reply({ items: [] }, 200);
    }) as unknown as typeof fetch;
    assert.equal((await calendarFetch(s.ctx, "/users/me/calendarList", {}, { fetch: f })).status, 200);
    assert.equal(cal, 1);
    const [c] = await s.db.select().from(uc).where(eq(uc.id, s.conn.id));
    assert.equal(c.status, "connected");
    assert.equal((await s.db.select().from(googleCalendars).where(eq(googleCalendars.connectionId, s.conn.id))).length, 1);
  } finally {
    await s.cleanup();
  }
});

test("explicit disconnect revokes at Google (stub), wipes the calendar cache and deletes the connection; nothing returned holds a token", { skip, timeout: 60_000 }, async () => {
  const s = await setup();
  try {
    const { getMyGoogleStatus, revokeGoogleConnection, getGoogleHealth } = await import("./connection");
    const { googleCalendars, userConnections: uc } = s.schema;
    await s.db.insert(googleCalendars).values({ workspaceId: s.ws.id, userId: s.u.id, connectionId: s.conn.id, googleId: "primary", name: "Pat", accessRole: "owner" });
    const status = await getMyGoogleStatus(s.ws.id, s.u.id);
    assert.equal(status.state, "connected");
    const health = await getGoogleHealth(s.ws.id, "cid.apps.example");
    for (const blob of [JSON.stringify(status), JSON.stringify(health)]) assert.ok(!/rt-secret-1|at-old|sealed|v1\./.test(blob));
    assert.equal(health.clientIdTail, "pps.example".slice(-6));
    const seen: { url: string; body: string }[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => { seen.push({ url: String(url), body: String(init?.body) }); return reply({}); }) as unknown as typeof fetch;
    assert.deepEqual(await revokeGoogleConnection(s.ws.id, s.u.id, f), { revoked: true });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, "https://oauth2.googleapis.com/revoke");
    assert.equal(new URLSearchParams(seen[0].body).get("token"), "rt-secret-1");
    assert.equal((await s.db.select().from(uc).where(eq(uc.id, s.conn.id))).length, 0);
    assert.equal((await s.db.select().from(googleCalendars).where(eq(googleCalendars.userId, s.u.id))).length, 0);
    assert.equal((await getMyGoogleStatus(s.ws.id, s.u.id)).state, "disconnected");
    assert.deepEqual(await revokeGoogleConnection(s.ws.id, s.u.id, f), { revoked: false });
  } finally {
    await s.cleanup();
  }
});

test("after an account switch, a Drive listing cached for the old account is not served", { skip, timeout: 60_000 }, async () => {
  const s = await setup();
  try {
    const { saveGoogleConnection } = await import("./connection");
    const { seal } = await import("../secret-box");
    const { fakeDrive, FOLDER } = await import("./_fake-drive");
    const { listDriveFolder, resetDriveListCache } = await import("./drive-list");
    resetDriveListCache();
    const d = fakeDrive();
    d.add({ id: "FOLDER00001", name: "Docs", mimeType: FOLDER });
    d.add({ id: "FILE0000001", name: "Old.txt", parents: ["FOLDER00001"] });
    const deps = { fetch: d.fetch, sleep: async () => {}, token: async () => ({ ok: true as const, token: "t" }), scopes: async () => ["https://www.googleapis.com/auth/drive.readonly"] };
    const names = async () => (await listDriveFolder(s.ctx, "FOLDER00001", {}, deps)).items.map((i) => i.name);
    assert.deepEqual(await names(), ["Old.txt"]);
    d.add({ id: "FILE0000002", name: "New.txt", parents: ["FOLDER00001"] });
    assert.deepEqual(await names(), ["Old.txt"], "cached");
    const who = { workspaceId: s.ws.id, userId: s.u.id };
    const grant = (email: string, sub: string) => ({ email, sub, scopes: ["openid"], accessSealed: seal("a"), refreshSealed: seal("r"), expiresAt: new Date(Date.now() + 3600_000) });
    await saveGoogleConnection(who, grant("ana@example.com", "sub-A"));
    assert.equal((await saveGoogleConnection(who, grant("bo@example.com", "sub-B"))).switched, true);
    assert.deepEqual(await names(), ["New.txt", "Old.txt"], "fetched again after the switch");
  } finally {
    await s.cleanup();
  }
});

test("connecting a different Google account wipes the old account's calendar cache and Drive answers; the same account keeps them", { skip, timeout: 60_000 }, async () => {
  const s = await setup();
  try {
    const { saveGoogleConnection } = await import("./connection");
    const { seal } = await import("../secret-box");
    const { googleCalendars, userConnections: uc, driveAccessCache } = s.schema;
    const who = { workspaceId: s.ws.id, userId: s.u.id };
    const grant = (email: string, sub: string | null) => ({ email, sub, scopes: ["openid", "https://www.googleapis.com/auth/calendar"], accessSealed: seal("at-x"), refreshSealed: seal("rt-x"), expiresAt: new Date(Date.now() + 3600_000) });
    await saveGoogleConnection(who, grant("ana@example.com", "sub-A"));
    const [c] = await s.db.select().from(uc).where(eq(uc.userId, s.u.id));
    assert.equal(c.googleSub, "sub-A");
    await s.db.update(uc).set({ recentFolders: [{ id: "f", driveId: null, name: "Old", path: "Old" }] }).where(eq(uc.id, c.id));
    const seed = async () => {
      await s.db.insert(googleCalendars).values({ workspaceId: s.ws.id, userId: s.u.id, connectionId: c.id, googleId: "primary", name: "Ana", accessRole: "owner" }).onConflictDoNothing();
      await s.db.insert(driveAccessCache).values({ connectionId: c.id, driveFileId: "file-1", state: "open", expiresAt: new Date(Date.now() + 60_000) }).onConflictDoNothing();
    };
    await seed();
    // The same account again (new scopes, new tokens): nothing is wiped.
    assert.deepEqual(await saveGoogleConnection(who, grant("ana@example.com", "sub-A")), { switched: false });
    assert.equal((await s.db.select().from(googleCalendars).where(eq(googleCalendars.userId, s.u.id))).length, 1);
    assert.equal((await s.db.select().from(driveAccessCache).where(eq(driveAccessCache.connectionId, c.id))).length, 1);
    assert.equal((await s.db.select().from(uc).where(eq(uc.id, c.id)))[0].recentFolders.length, 1);
    // A different account: the old one's data goes before the new tokens are saved.
    assert.deepEqual(await saveGoogleConnection(who, grant("bo@example.com", "sub-B")), { switched: true });
    assert.equal((await s.db.select().from(googleCalendars).where(eq(googleCalendars.userId, s.u.id))).length, 0);
    assert.equal((await s.db.select().from(driveAccessCache).where(eq(driveAccessCache.connectionId, c.id))).length, 0);
    const [after2] = await s.db.select().from(uc).where(eq(uc.id, c.id));
    assert.deepEqual([after2.googleSub, after2.accountEmail, after2.recentFolders.length, after2.status], ["sub-B", "bo@example.com", 0, "connected"]);
    // A connection made before 7.5 has no sub: a different email counts as a switch too.
    await s.db.update(uc).set({ googleSub: null }).where(eq(uc.id, c.id));
    await seed();
    assert.deepEqual(await saveGoogleConnection(who, grant("cy@example.com", "sub-C")), { switched: true });
    assert.equal((await s.db.select().from(googleCalendars).where(eq(googleCalendars.userId, s.u.id))).length, 0);
  } finally {
    await s.cleanup();
  }
});
