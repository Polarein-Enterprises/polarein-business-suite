/*
 * 7.3 phase B against Postgres: sealed keys never leak, env fallback, a wrong APP_SECRET, test-connection only with a key,
 * provider selection and the adapters against a stub fetch (no real provider is ever called). Skipped without DATABASE_URL;
 * run: pnpm tsx --env-file=.env --test src/server/integrations.db.test.ts
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";

// These tests describe a server with no Google keys of its own; the real .env now holds PBS's Google client (22 Dec 2026).
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;

const skip = !process.env.DATABASE_URL;
const SECRET = "test-not-real-abcdef123456";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const stub = (routes: Record<string, (url: string, init?: RequestInit) => { status?: number; body: unknown }>) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    const key = Object.keys(routes).find((k) => u.startsWith(k));
    if (!key) throw new Error(`unexpected call ${u}`);
    const r = routes[key](u, init);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { f, calls };
};

test("keys: sealed, masked, env fallback, wrong APP_SECRET, harmless test, adapters", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("./db");
  const integ = await import("./integrations");
  const plat = await import("./meetings/platforms");
  const link = await import("./meetings/link");
  const svc = await import("./meetings/service");
  const { seal } = await import("./secret-box");
  const { workspaces, users, meetings, userConnections } = schema;
  const tag = `zz-key-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const origSecret = process.env.APP_SECRET;
  try {
    assert.ok((origSecret ?? "").length >= 32, "APP_SECRET must be set (run with --env-file=.env)");
    const [u] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${tag}@example.com`, name: "Owner", role: "owner" }).returning();

    // Empty: nothing, and "test connection" makes no call without a key.
    assert.equal(await integ.getCredential(ws.id, "anthropic", {}), null);
    const none = stub({});
    assert.equal((await integ.testIntegration(ws.id, "anthropic", none.f)).ok, false);
    assert.equal(none.calls.length, 0, "no outbound call without a key");

    // Env fallback, labelled as such.
    const envCred = await integ.getCredential(ws.id, "anthropic", { ANTHROPIC_API_KEY: "env-key-0000" });
    assert.deepEqual(envCred, { values: { apiKey: "env-key-0000" }, source: "env" });
    const envView = (await integ.listIntegrations(ws.id, { ANTHROPIC_API_KEY: "env-key-0000" })).find((v) => v.id === "anthropic")!;
    assert.equal(envView.state, "env");
    assert.equal(envView.fields[0].set, true);
    assert.equal(JSON.stringify(envView).includes("env-key-0000"), false, "env value not exposed either");

    // Save: the view and every return value carry no plaintext; only the last 4.
    await integ.saveIntegration(ws.id, u.id, "anthropic", { apiKey: SECRET });
    const views = await integ.listIntegrations(ws.id, {});
    assert.equal(JSON.stringify(views).includes(SECRET), false, "view must not contain the secret");
    const a = views.find((v) => v.id === "anthropic")!;
    assert.deepEqual([a.state, a.fields[0].set, a.fields[0].hint, a.fields[0].value], ["saved", true, "3456", ""]);
    const [row] = await db.select().from(schema.integrationCredentials).where(eq(schema.integrationCredentials.workspaceId, ws.id));
    assert.equal(JSON.stringify(row).includes(SECRET), false, "stored sealed, not plain");
    assert.equal((await integ.getCredential(ws.id, "anthropic", { ANTHROPIC_API_KEY: "env-key-0000" }))?.source, "saved", "saved wins over env");

    // The harmless test call uses the saved key and records the outcome.
    const ok = stub({ [integ.ENDPOINTS.anthropicModels()]: () => ({ body: { data: [] } }) });
    assert.equal((await integ.testIntegration(ws.id, "anthropic", ok.f)).ok, true);
    assert.equal((ok.calls[0].init?.headers as Record<string, string>)["x-api-key"], SECRET);
    const bad = stub({ [integ.ENDPOINTS.anthropicModels()]: () => ({ status: 401, body: {} }) });
    const failed = await integ.testIntegration(ws.id, "anthropic", bad.f);
    assert.equal(failed.ok, false);
    assert.equal(JSON.stringify(failed).includes(SECRET), false);

    // Wrong APP_SECRET: unreadable, clear state, env (or nothing) takes over.
    process.env.APP_SECRET = "x".repeat(40);
    assert.equal((await integ.listIntegrations(ws.id, {})).find((v) => v.id === "anthropic")!.state, "unreadable");
    assert.equal(await integ.getCredential(ws.id, "anthropic", {}), null);
    process.env.APP_SECRET = origSecret;
    assert.equal((await integ.getCredential(ws.id, "anthropic", {}))?.values.apiKey, SECRET);

    // Replace keeps nothing stale; remove clears.
    await integ.saveIntegration(ws.id, u.id, "anthropic", { apiKey: "another-key-98765" });
    assert.equal((await integ.listIntegrations(ws.id, {})).find((v) => v.id === "anthropic")!.fields[0].hint, "8765");
    await integ.removeIntegration(ws.id, u.id, "anthropic");
    assert.equal(await integ.getCredential(ws.id, "anthropic", {}), null);
    assert.equal((await integ.listIntegrations(ws.id, {})).find((v) => v.id === "anthropic")!.state, "empty");

    // Platform selection: Jitsi always, the rest need keys; nothing invented.
    const ctx = { workspaceId: ws.id, userId: u.id, email: u.email };
    const states = Object.fromEntries((await plat.platformStates(ctx)).map((s) => [s.id, s.state]));
    assert.deepEqual(states, { jitsi: "ready", google_meet: "needs_key", zoom: "needs_key", teams: "needs_key", webex: "needs_key", other: "ready" });
    const j = await plat.PLATFORMS.jitsi.createLink(ctx, { title: "t", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", attendeeEmails: [] });
    assert.ok(j.ok && /^https:\/\/meet\.jit\.si\/[a-z0-9]{18}$/.test(j.joinUrl));
    for (const id of ["google_meet", "zoom", "teams"] as const) {
      const r = await plat.PLATFORMS[id].createLink(ctx, { title: "t", startsAt: new Date(), endsAt: new Date(), timeZone: "UTC", attendeeEmails: [] }, (() => assert.fail("no call without a key")) as unknown as typeof fetch);
      assert.ok(!r.ok && r.reason === "needs_key" && /Keys & connections/.test(r.message), id);
    }

    // Meeting flow: Jitsi link on create; Google without keys leaves no link.
    const mk = async (platform: string) => (await svc.startMeeting(u, { mode: "notes_only", language: "en", title: `ZZ ${tag} ${platform}`, platform, consent: true })).meetingId;
    const m1 = await mk("jitsi");
    const [r1] = await db.select().from(meetings).where(eq(meetings.id, m1));
    assert.equal(r1.platformStatus, "ready");
    assert.match(r1.joinUrl ?? "", /^https:\/\/meet\.jit\.si\/[a-z0-9]{18}$/);
    const m2 = await mk("google_meet");
    const [r2] = await db.select().from(meetings).where(eq(meetings.id, m2));
    assert.deepEqual([r2.platformStatus, r2.joinUrl], ["needs_connection", null]);
    assert.match(r2.platformError ?? "", /Keys & connections/);
    // Share to attendees: in-app only.
    const other = (await db.insert(users).values({ workspaceId: ws.id, email: `p2-${tag}@example.com`, name: "P Two", role: "member" }).returning())[0];
    assert.deepEqual(await link.notifyLinkTo(u, m1, "ZZ", [other.id, u.id]), { notified: 1 });

    // Google adapter against a stub: Calendar event with Meet request, no attendee emails sent by Google.
    await integ.saveIntegration(ws.id, u.id, "google", { clientId: "cid.apps.example", clientSecret: "gsecret-value-0001" });
    await db.insert(userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: ["calendar.events"], accessSealed: seal("at-old"), refreshSealed: seal("rt-1"), expiresAt: new Date(Date.now() - 1000) });
    const g = stub({
      "https://oauth2.googleapis.com/token": () => ({ body: { access_token: "at-new", expires_in: 3600 } }),
      "https://www.googleapis.com/calendar/v3/calendars/primary/events": () => ({ body: { id: "ev1", hangoutLink: "https://meet.google.com/abc-defg-hij", conferenceData: { conferenceId: "abc-defg-hij" } } }),
    });
    const input = { title: "ZZ", startsAt: new Date(), endsAt: new Date(Date.now() + 3600_000), timeZone: "Asia/Kolkata", attendeeEmails: ["a@example.com"] };
    const gr = await plat.PLATFORMS.google_meet.createLink(ctx, input, g.f);
    assert.ok(gr.ok && gr.joinUrl === "https://meet.google.com/abc-defg-hij" && gr.externalEventId === "ev1");
    const ev = g.calls.find((c) => c.url.includes("/events"))!;
    assert.match(ev.url, /conferenceDataVersion=1/);
    assert.match(ev.url, /sendUpdates=none/);
    assert.equal((ev.init?.headers as Record<string, string>).authorization, "Bearer at-new", "expired token was refreshed first");
    assert.match(String(ev.init?.body), /hangoutsMeet/);
    assert.equal(JSON.stringify((await integ.listIntegrations(ws.id, {})).find((v) => v.id === "google")).includes("gsecret-value-0001"), false);
    // Refresh refused: connection marked expired, "connect again", never a link.
    await db.update(userConnections).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(userConnections.userId, u.id));
    const g2 = stub({ "https://oauth2.googleapis.com/token": () => ({ status: 400, body: { error: "invalid_grant" } }) });
    const gr2 = await plat.PLATFORMS.google_meet.createLink(ctx, input, g2.f);
    assert.ok(!gr2.ok && gr2.reason === "needs_connection");
    assert.equal((await plat.platformStates(ctx)).find((s) => s.id === "google_meet")!.state, "needs_connection");

    // Zoom and Teams against stubs.
    await integ.saveIntegration(ws.id, u.id, "zoom", { accountId: "acct", clientId: "zid", clientSecret: "zoom-secret-0001" });
    const z = stub({ "https://zoom.us/oauth/token": () => ({ body: { access_token: "zt" } }), "https://api.zoom.us/v2/users/": () => ({ body: { id: 99, join_url: "https://zoom.us/j/99" } }) });
    const zr = await plat.PLATFORMS.zoom.createLink(ctx, input, z.f);
    assert.ok(zr.ok && zr.joinUrl === "https://zoom.us/j/99");
    assert.match(z.calls[1].url, new RegExp(encodeURIComponent(u.email).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    await integ.saveIntegration(ws.id, u.id, "microsoft", { tenantId: "tid", clientId: "mid", clientSecret: "ms-secret-00001" });
    const t = stub({ "https://login.microsoftonline.com/": () => ({ body: { access_token: "mt" } }), "https://graph.microsoft.com/v1.0/users/": () => ({ body: { id: "om1", joinWebUrl: "https://teams.microsoft.com/l/meetup-join/x" } }) });
    const tr = await plat.PLATFORMS.teams.createLink(ctx, input, t.f);
    assert.ok(tr.ok && tr.joinUrl.startsWith("https://teams.microsoft.com/"));
    const t2 = stub({ "https://login.microsoftonline.com/": () => ({ status: 401, body: { error: "invalid_client" } }) });
    const tr2 = await plat.PLATFORMS.teams.createLink(ctx, input, t2.f);
    assert.ok(!tr2.ok && tr2.reason === "failed" && !/ms-secret/.test(tr2.message));
  } finally {
    process.env.APP_SECRET = origSecret;
    const { sql } = await import("drizzle-orm");
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql.raw(`delete from notifications where workspace_id = '${ws.id}'`));
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});

test("secret-box and credential rows are only touched by server code, never client components", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(path.join(d, n)).isDirectory() ? walk(path.join(d, n)) : [path.join(d, n)]));
  for (const f of walk(path.join(process.cwd(), "src/components")).filter((f) => /\.tsx?$/.test(f))) {
    const s = readFileSync(f, "utf8");
    assert.ok(!/secret-box|secretSealed|refreshSealed|accessSealed/.test(s), f);
  }
});
