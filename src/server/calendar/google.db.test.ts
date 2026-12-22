/*
 * 7.4 T0 against Postgres: calendarFetch on the real Google connection (expired token is refreshed first; a 401 marks the
 * connection expired) and the guest gate. Google is a stub fetch. Skipped without DATABASE_URL; run:
 *   pnpm exec tsx --env-file=.env --test src/server/calendar/google.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("calendarFetch refreshes an expired token, marks the connection on 401; guests are FORBIDDEN", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const integ = await import("../integrations");
  const { calendarFetch, GoogleReconnect } = await import("./google");
  const { requireCalendarUser } = await import("./core");
  const { workspaces, users, userConnections } = schema;
  const tag = `zz-t0-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const u = await person("owner", "admin");
    const guest = await person("guest", "guest");
    await integ.saveIntegration(ws.id, u.id, "google", { clientId: "cid.apps.example", clientSecret: "gsecret-value-0001" });
    await db.insert(userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: ["https://www.googleapis.com/auth/calendar"], accessSealed: seal("at-old"), refreshSealed: seal("rt-1"), expiresAt: new Date(Date.now() - 1000) });
    const ctx = { workspaceId: ws.id, userId: u.id, email: u.email };

    const seen: { url: string; auth: string | null }[] = [];
    let status = 200;
    const f = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      if (String(url).startsWith("https://oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "at-new", expires_in: 3600 }), { status: 200 });
      return new Response("{}", { status });
    }) as typeof fetch;

    // Token refresh path: the expired access token is replaced before the Calendar call.
    assert.equal((await calendarFetch(ctx, "/users/me/calendarList", {}, { fetch: f })).status, 200);
    assert.match(seen[0].url, /oauth2\.googleapis\.com\/token/);
    assert.equal(seen[1].auth, "Bearer at-new");

    // 401 from Calendar: connection is marked expired, GOOGLE_RECONNECT thrown.
    status = 401;
    await assert.rejects(calendarFetch(ctx, "/users/me/calendarList", {}, { fetch: f }), GoogleReconnect);
    const [c] = await db.select().from(userConnections).where(eq(userConnections.userId, u.id));
    assert.equal(c.status, "expired");
    // Now the connection is unusable, so the next call fails without asking Google.
    const n = seen.length;
    await assert.rejects(calendarFetch(ctx, "/users/me/calendarList", {}, { fetch: f }), GoogleReconnect);
    assert.equal(seen.length, n);

    // Guest gate (D8).
    assert.equal(requireCalendarUser(u), u);
    assert.throws(() => requireCalendarUser(guest), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
  } finally {
    await db.delete(userConnections).where(eq(userConnections.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(schema.integrationCredentials).where(eq(schema.integrationCredentials.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
