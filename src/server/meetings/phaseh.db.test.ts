/*
 * 7.3 phase H against Postgres, with stub fetches only (no provider or Claude is ever called): database-backed limits,
 * Sarvam test connection, per-person Microsoft Teams, Meet spaces for instant meetings, email invitations with an .ics
 * file and the hourly email limit, AI tie-breaking of action-item routing. Skipped without DATABASE_URL; run:
 * pnpm tsx --env-file=.env --test src/server/meetings/phaseh.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
delete process.env.ANTHROPIC_BASE_URL; // the stub answers the default address
delete process.env.ANTHROPIC_API_KEY;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

type Route = (url: string, init?: RequestInit) => { status?: number; body: unknown };
const stub = (routes: Record<string, Route>) => {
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
const headersOf = (i?: RequestInit) => i?.headers as Record<string, string>;

test("limits are counted in Postgres and shared", { skip, timeout: 30_000 }, async () => {
  const { limited } = await import("./ratelimit");
  const { db, schema } = await import("../db");
  const key = `zz-h-${Date.now()}`;
  const t = Date.now();
  try {
    for (let i = 0; i < 3; i++) assert.equal(await limited(key, 3, 60_000, t), false);
    assert.equal(await limited(key, 3, 60_000, t), true);
    assert.equal(await limited(`${key}-other`, 3, 60_000, t), false, "keys are independent");
    assert.equal(await limited(key, 3, 60_000, t + 61_000), false, "a new window starts clean");
    const rows = await db.select().from(schema.formRateLimits);
    assert.ok(rows.some((r) => r.bucket.endsWith(key) && r.hits === 4), "the count is a table row, not process memory");
  } finally {
    for (const k of [key, `${key}-other`]) await db.delete(schema.formRateLimits).where(eq(schema.formRateLimits.bucket, `meetings:60000:${k}`));
  }
});

test("phase H: Sarvam test, Microsoft per person, Meet space, invitations, AI routing tie-break", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const integ = await import("../integrations");
  const plat = await import("./platforms");
  const link = await import("./link");
  const svc = await import("./service");
  const tasks = await import("./tasks");
  const sum = await import("./summary");
  const { seal } = await import("../secret-box");
  const { idTokenEmail } = await import("../connections");
  const { workspaces, users, userConnections, teamspaces, teamspaceMembers, meetings, meetingActionItems } = schema;
  const tag = `zz-h-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "owner" | "member" | "guest" = "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.toLowerCase()}-${tag}@example.com`, name, role }).returning())[0];
    const owner = await person("Owner", "owner");
    const bob = await person("Bob");
    const ctx = { workspaceId: ws.id, userId: owner.id, email: owner.email };
    const input = { title: "Sync", startsAt: new Date(Date.now() + 3600_000), endsAt: new Date(Date.now() + 7200_000), timeZone: "UTC", attendeeEmails: [] as string[] };

    // 1. Sarvam: no call without a key; the key goes in the documented header; only a refusal fails.
    const none = stub({});
    assert.equal((await integ.testIntegration(ws.id, "sarvam", none.f)).ok, false);
    assert.equal(none.calls.length, 0);
    await integ.saveIntegration(ws.id, owner.id, "sarvam", { apiKey: "sarvam-secret-12345" });
    const okS = stub({ [integ.ENDPOINTS.sarvam]: () => ({ body: { language_code: "en-IN" } }) });
    assert.equal((await integ.testIntegration(ws.id, "sarvam", okS.f)).ok, true);
    assert.equal(headersOf(okS.calls[0].init)["api-subscription-key"], "sarvam-secret-12345");
    const r403 = await integ.testIntegration(ws.id, "sarvam", stub({ [integ.ENDPOINTS.sarvam]: () => ({ status: 403, body: {} }) }).f);
    assert.ok(!r403.ok && !/sarvam-secret/.test(r403.message));
    assert.equal((await integ.testIntegration(ws.id, "sarvam", stub({ [integ.ENDPOINTS.sarvam]: () => ({ status: 500, body: {} }) }).f)).ok, false);

    // 2. Microsoft per person. No app saved: inert (needs_key), no call.
    assert.equal((await plat.PLATFORMS.teams.availability(ctx)).state, "needs_key");
    assert.equal(await plat.microsoftAccessToken(ctx, none.f), null);
    await integ.saveIntegration(ws.id, owner.id, "microsoft", { tenantId: "tid", clientId: "mid", clientSecret: "ms-secret-00001" });
    assert.deepEqual(await plat.PLATFORMS.teams.availability(ctx), { state: "ready", hint: "Connected by your admin" });
    const asApp = stub({ "https://login.microsoftonline.com/": () => ({ body: { access_token: "app-token" } }), "https://graph.microsoft.com/v1.0/users/": () => ({ body: { id: "om-app", joinWebUrl: "https://teams.microsoft.com/l/meetup-join/app" } }) });
    assert.ok((await plat.PLATFORMS.teams.createLink(ctx, input, asApp.f)).ok);
    assert.ok(asApp.calls[1].url.startsWith(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(owner.email)}/onlineMeetings`), "not connected: the organisation app acts for the person");

    await db.insert(userConnections).values({ workspaceId: ws.id, userId: owner.id, provider: "microsoft", accountEmail: owner.email, scopes: plat.MS_SCOPES, accessSealed: seal("user-token"), refreshSealed: seal("user-refresh"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
    assert.deepEqual(await plat.PLATFORMS.teams.availability(ctx), { state: "ready", hint: "Your Microsoft account" });
    const own = stub({ "https://graph.microsoft.com/v1.0/me/onlineMeetings": () => ({ body: { id: "om-me", joinWebUrl: "https://teams.microsoft.com/l/meetup-join/me" } }) });
    const a2 = await plat.PLATFORMS.teams.createLink(ctx, input, own.f);
    assert.ok(a2.ok && a2.platformMeetingId === "om-me");
    assert.equal(own.calls.length, 1, "no app token needed");
    assert.equal(headersOf(own.calls[0].init).authorization, "Bearer user-token");
    const up = stub({ "https://graph.microsoft.com/v1.0/me/onlineMeetings/om-me": () => ({ body: {} }) });
    assert.ok((await plat.PLATFORMS.teams.updateLink!(ctx, { externalEventId: null, platformMeetingId: "om-me" }, input, up.f)).ok);
    assert.equal(up.calls[0].init?.method, "PATCH");

    // Expired access token: refreshed from the sealed refresh token and stored sealed.
    await db.update(userConnections).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(userConnections.userId, owner.id));
    const refresh = stub({ "https://login.microsoftonline.com/tid/": () => ({ body: { access_token: "fresh-token", refresh_token: "fresh-refresh", expires_in: 3600 } }) });
    assert.equal(await plat.microsoftAccessToken(ctx, refresh.f), "fresh-token");
    assert.match(String(refresh.calls[0].init?.body), /grant_type=refresh_token/);
    const [row] = await db.select().from(userConnections).where(eq(userConnections.userId, owner.id));
    assert.ok(!JSON.stringify(row).includes("fresh-token") && row.status === "connected");
    // A revoked grant: marked expired, and Teams falls back to the organisation app.
    await db.update(userConnections).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(userConnections.userId, owner.id));
    const revoked = stub({ "https://login.microsoftonline.com/tid/": () => ({ status: 400, body: { error: "invalid_grant" } }) });
    assert.equal(await plat.microsoftAccessToken(ctx, revoked.f), null);
    assert.equal((await db.select().from(userConnections).where(eq(userConnections.userId, owner.id)))[0].status, "expired");
    assert.deepEqual(await plat.PLATFORMS.teams.availability(ctx), { state: "ready", hint: "Connected by your admin" });
    // The id token's email is read only when its audience is our client.
    const jwt = (c: object) => `h.${Buffer.from(JSON.stringify(c)).toString("base64url")}.s`;
    assert.equal(idTokenEmail(jwt({ aud: "mid", preferred_username: "Me@Corp.com" }), "mid"), "me@corp.com");
    assert.equal(idTokenEmail(jwt({ aud: "other", email: "me@corp.com" }), "mid"), null);
    assert.equal(idTokenEmail("garbage", "mid"), null);

    // 3. Meet: an instant meeting with the new scope makes a space; without it, or on refusal, the Calendar event path.
    await integ.saveIntegration(ws.id, owner.id, "google", { clientId: "gid", clientSecret: "g-secret-00001" });
    await db.insert(userConnections).values({ workspaceId: ws.id, userId: owner.id, provider: "google", accountEmail: owner.email, scopes: ["openid", "email", "https://www.googleapis.com/auth/calendar.events"], accessSealed: seal("g-token"), refreshSealed: seal("g-refresh"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
    const cal = { "https://www.googleapis.com/calendar/v3/calendars/primary/events": () => ({ body: { id: "ev1", hangoutLink: "https://meet.google.com/cal-path-x" } }) };
    const space = { "https://meet.googleapis.com/v2/spaces": () => ({ body: { name: "spaces/abc", meetingUri: "https://meet.google.com/abc-defg-hij" } }) };
    const old = stub({ ...space, ...cal });
    const g0 = await plat.PLATFORMS.google_meet.createLink(ctx, { ...input, instant: true }, old.f);
    assert.ok(g0.ok && g0.joinUrl.endsWith("cal-path-x") && old.calls.every((c) => c.url.startsWith("https://www.googleapis.com/calendar")), "an old connection has no Meet scope");
    await db.update(userConnections).set({ scopes: plat.GOOGLE_SCOPES }).where(eq(userConnections.provider, "google"));
    const sp = stub({ ...space, ...cal });
    const g1 = await plat.PLATFORMS.google_meet.createLink(ctx, { ...input, instant: true }, sp.f);
    assert.ok(g1.ok && g1.joinUrl === "https://meet.google.com/abc-defg-hij" && g1.platformMeetingId === "spaces/abc" && !g1.externalEventId);
    assert.equal(sp.calls.length, 1, "no calendar event for an instant meeting");
    const planned = stub({ ...space, ...cal });
    const g2 = await plat.PLATFORMS.google_meet.createLink(ctx, input, planned.f);
    assert.ok(g2.ok && g2.externalEventId === "ev1" && planned.calls.every((c) => !c.url.includes("meet.googleapis")), "a planned meeting is still a calendar event");
    const refused = stub({ "https://meet.googleapis.com/v2/spaces": () => ({ status: 403, body: {} }), ...cal });
    const g3 = await plat.PLATFORMS.google_meet.createLink(ctx, { ...input, instant: true }, refused.f);
    assert.ok(g3.ok && g3.externalEventId === "ev1", "a Meet API refusal falls back to the calendar event");

    // 4. Invitations: only for planned meetings, an .ics with no attendees, only to people with access, hourly limit.
    const { meetingId } = await svc.scheduleMeeting(owner, { title: "ZZ planning; with, commas", startsAt: new Date(Date.now() + 86_400_000).toISOString(), durationMinutes: 30, language: "en", attendees: [{ userId: bob.id }], context: { type: "personal" }, platform: null, agenda: "Roadmap; budget" });
    const mails: { to: string; subject: string; attachments?: { filename: string; content: string; contentType: string }[] }[][] = [];
    const deps = (sent = 0) => ({ ready: true, mode: "log", baseUrl: "http://localhost:3100", sentLastHour: async () => sent, send: async (m: (typeof mails)[number]) => (mails.push(m), m.map((x) => ({ to: x.to, status: "logged", error: null }))) });
    const stranger = await person("Stranger");
    const inv = await link.emailLinkTo(owner, meetingId, [bob.id, stranger.id], deps(), { invite: true });
    assert.deepEqual([inv.emailed, inv.skipped], [1, 1]);
    const m1 = mails[0][0];
    assert.equal(m1.to, bob.email);
    assert.match(m1.subject, /^Invitation: /);
    const ics = m1.attachments![0];
    assert.equal(ics.filename, "invite.ics");
    assert.match(ics.contentType, /^text\/calendar/);
    assert.ok(/BEGIN:VEVENT/.test(ics.content) && !/ATTENDEE|ORGANIZER/.test(ics.content), "no attendee lines: a calendar app can't invite anyone");
    assert.match(ics.content, /SUMMARY:ZZ planning\\; with\\, commas/);
    assert.match(ics.content, /Roadmap\\; budget/);
    await assert.rejects(link.emailLinkTo(owner, meetingId, [bob.id], deps()), /no link to send/);
    mails.length = 0;
    await assert.rejects(link.emailLinkTo(owner, meetingId, [bob.id], deps(30), { invite: true }), /30 emails this hour/);
    assert.equal(mails.length, 0, "nothing was sent over the limit");
    await db.update(meetings).set({ status: "ready" }).where(eq(meetings.id, meetingId));
    await assert.rejects(link.emailLinkTo(owner, meetingId, [bob.id], deps(), { invite: true }), /planned meeting/);

    // 5. Routing tie-break: only when the rules found nothing, key present, names and text only, a bad answer changes nothing.
    const team = async (name: string) => {
      const [t] = await db.insert(teamspaces).values({ workspaceId: ws.id, name, createdBy: owner.id }).returning();
      await db.insert(teamspaceMembers).values({ teamspaceId: t.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
      return t;
    };
    const T1 = await team(`ZZ Alpha ${tag}`);
    const T2 = await team(`ZZ Beta ${tag}`);
    const m2 = await svc.startMeeting(owner, { title: "ZZ route", mode: "notes_only", language: "en", attendees: [], consent: true, context: { type: "personal" } });
    const item = (await sum.addActionItem(owner, m2.meetingId, { text: "Send the invoice reminder" })) as { id: string };
    const noKey = stub({});
    let rev = await tasks.reviewActionItems(owner, m2.meetingId, noKey.f);
    assert.equal(rev.items.find((i) => i.id === item.id)!.teamspaceId, null);
    assert.equal(noKey.calls.length, 0, "no key: no call, the person picks");
    await integ.saveIntegration(ws.id, owner.id, "anthropic", { apiKey: "sk-test-not-real-0001" });
    const reset = () => db.update(meetingActionItems).set({ suggestedTeamspaceId: null, suggestionReason: null }).where(eq(meetingActionItems.id, item.id));
    await reset();
    const claude = (inp: unknown, status = 200) => stub({ "https://api.anthropic.com/": () => ({ status, body: { content: [{ type: "tool_use", name: "choose_teamspace", input: inp }], usage: {} } }) });
    const pick = claude({ teamspace: 2, reason: "Invoices are Beta's" });
    rev = await tasks.reviewActionItems(owner, m2.meetingId, pick.f);
    const got = rev.items.find((i) => i.id === item.id)!;
    assert.ok([T1.id, T2.id].includes(got.teamspaceId!) && /^Suggested by AI/.test(got.suggestionReason ?? ""));
    const sent = JSON.parse(String(pick.calls[0].init?.body)).messages[0].content as string;
    assert.match(sent, /Send the invoice reminder/);
    assert.ok(!sent.includes(owner.email) && !sent.includes(owner.name), "no personal data in the prompt");
    await reset();
    rev = await tasks.reviewActionItems(owner, m2.meetingId, claude({ teamspace: 99 }).f);
    assert.equal(rev.items.find((i) => i.id === item.id)!.teamspaceId, null, "a number outside the list is ignored");
    await reset();
    rev = await tasks.reviewActionItems(owner, m2.meetingId, claude({}, 500).f);
    assert.equal(rev.items.find((i) => i.id === item.id)!.teamspaceId, null, "a failing model leaves the deterministic result");
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from audit_log where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from teamspaces where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
