/*
 * 7.5 phase 11 against Postgres: the daily purge removes only expired Drive access rows; the sweep marks an invalid_grant
 * connection broken, leaves a good one alone, and no token shows in the result. Google is a stub fetch. Run:
 *   pnpm exec tsx --env-file=.env --test src/server/google/sweep.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status });

test("purge removes only expired rows; sweep marks the revoked idle connection and spares the good and the recent", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const integ = await import("../integrations");
  const { purgeGoogle, sweepGoogleConnections } = await import("../../../server/google-sweep");
  const tag = `zz-g11-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const mk = async (n: string, lastUsedAt: Date) => {
    const [u] = await db.insert(schema.users).values({ workspaceId: ws.id, email: `${n}-${tag}@example.com`, name: n, role: "member" }).returning();
    const [c] = await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: ["openid"], accessSealed: seal("at-old"), refreshSealed: seal(`rt-secret-${n}`), expiresAt: new Date(Date.now() - 1000), status: "connected", lastUsedAt }).returning();
    return { u, c };
  };
  const old = new Date(Date.now() - 40 * 86_400_000);
  try {
    const revoked = await mk("revoked", old);
    const good = await mk("good", old);
    const recent = await mk("recent", new Date());
    await integ.saveIntegration(ws.id, revoked.u.id, "google", { clientId: "cid.apps.example", clientSecret: "gsecret-value-0001" });
    // purge
    const day = 86_400_000;
    await db.insert(schema.driveAccessCache).values([
      { connectionId: good.c.id, driveFileId: "f-old", state: "open", expiresAt: new Date(Date.now() - day) },
      { connectionId: good.c.id, driveFileId: "f-new", state: "open", expiresAt: new Date(Date.now() + day) },
    ]);
    const p = await purgeGoogle(new Date());
    assert.ok(p.accessCache >= 1);
    const left = await db.select().from(schema.driveAccessCache).where(eq(schema.driveAccessCache.connectionId, good.c.id));
    assert.deepEqual(left.map((r) => r.driveFileId), ["f-new"]);
    // sweep
    const asked: string[] = [];
    const f = (async (_u: string, init: RequestInit) => {
      const body = String(init.body);
      asked.push(body);
      return body.includes("rt-secret-revoked") ? reply({ error: "invalid_grant" }, 400) : reply({ access_token: "at-new", expires_in: 3600 });
    }) as unknown as typeof fetch;
    const out = await sweepGoogleConnections(new Date(), { fetch: f, workspaceId: ws.id });
    assert.deepEqual(out, { checked: 2, broken: 1 });
    assert.equal(asked.length, 2); // the recent one was not touched
    const status = async (id: string) => (await db.select().from(schema.userConnections).where(eq(schema.userConnections.id, id)))[0];
    assert.equal((await status(revoked.c.id)).status, "expired");
    assert.equal((await status(revoked.c.id)).lastErrorCode, "invalid_grant");
    assert.equal((await status(good.c.id)).status, "connected");
    assert.equal((await status(recent.c.id)).status, "connected");
    assert.ok(!JSON.stringify(out).includes("at-new") && !JSON.stringify(out).includes("rt-secret"));
  } finally {
    await db.delete(schema.notifications).where(eq(schema.notifications.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.pages).where(eq(schema.pages.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(schema.integrationCredentials).where(eq(schema.integrationCredentials.workspaceId, ws.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  }
});
