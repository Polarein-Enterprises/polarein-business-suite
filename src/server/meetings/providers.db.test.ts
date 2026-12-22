/*
 * 7.3 meeting providers against Postgres: Jitsi (key-less, JWT for self-hosted), Webex and Zoom create/update/cancel,
 * "Other link", the per-provider on/off switch, Webex/Jitsi Settings save and test, and scheduling with options and repeats.
 * Every provider call goes to a stub fetch; no key is real. Skipped without DATABASE_URL; run:
 *   pnpm tsx --env-file=.env --test src/server/meetings/providers.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
const realFetch = globalThis.fetch;

after(async () => {
  globalThis.fetch = realFetch;
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

type Call = { method: string; url: string; body: string };
const fake = (routes: (c: Call) => { status?: number; body?: unknown } | undefined) => {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const c = { method: init?.method ?? "GET", url: String(url), body: String(init?.body ?? "") };
    calls.push(c);
    const r = routes(c);
    if (!r) throw new Error(`unexpected ${c.method} ${c.url}`);
    return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { f, calls };
};

test("providers: jitsi, webex, zoom, other, switch, settings, options and repeats", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const link = await import("./link");
  const integ = await import("../integrations");
  const plat = await import("./platforms");
  const { seal } = await import("../secret-box");
  const { workspaces, users, meetings, userConnections } = schema;
  const tag = `zz-prov-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${tag}@example.com`, name: "Owner", role: "admin" }).returning();
    const ctx = { workspaceId: ws.id, userId: owner.id, email: owner.email };
    const row = async (id: string) => (await db.select().from(meetings).where(eq(meetings.id, id)))[0];
    const at = new Date(Date.now() + 5 * 3600_000);
    const input = { title: "ZZ call", startsAt: at, endsAt: new Date(at.getTime() + 1800_000), timeZone: "Asia/Kolkata", attendeeEmails: ["x@example.com"] };

    // Jitsi: no key; a self-hosted server with an app id and secret gets a signed token, and the secret is sealed.
    await integ.saveIntegration(ws.id, owner.id, "jitsi", { baseUrl: "https://jitsi.example.com", appId: "pbs-app", appSecret: "jitsi-secret-0001" });
    const j = await plat.PLATFORMS.jitsi.createLink(ctx, input);
    assert.ok(j.ok && j.joinUrl.startsWith("https://jitsi.example.com/") && j.joinUrl.includes("?jwt="));
    const jwt = j.ok ? j.joinUrl.split("jwt=")[1] : "";
    const [h, b, sig] = jwt.split(".");
    assert.equal(JSON.parse(Buffer.from(b, "base64url").toString()).iss, "pbs-app");
    const { createHmac } = await import("node:crypto");
    assert.equal(createHmac("sha256", "jitsi-secret-0001").update(`${h}.${b}`).digest("base64url"), sig);
    assert.equal(JSON.stringify(await integ.listIntegrations(ws.id, {})).includes("jitsi-secret-0001"), false, "masked after save");
    const jt = fake((c) => (c.url.startsWith("https://jitsi.example.com") ? { body: {} } : undefined));
    assert.equal((await integ.testIntegration(ws.id, "jitsi", jt.f)).ok, true);

    // Other link: the pasted https link is the join link; anything else is refused with a message.
    const o = await plat.PLATFORMS.other.createLink(ctx, { ...input, customUrl: "https://whereby.com/zz-room" });
    assert.ok(o.ok && o.joinUrl === "https://whereby.com/zz-room");
    const o2 = await plat.PLATFORMS.other.createLink(ctx, { ...input, customUrl: "http://insecure.example" });
    assert.ok(!o2.ok && /https/.test(o2.message));

    // Webex: nothing without a key, then a connection is needed, then create/update/cancel (no invitees, sendEmail false).
    const nokey = await plat.PLATFORMS.webex.createLink(ctx, input, (() => assert.fail("no call without a key")) as unknown as typeof fetch);
    assert.ok(!nokey.ok && nokey.reason === "needs_key");
    await integ.saveIntegration(ws.id, owner.id, "webex", { clientId: "webex-client-id", clientSecret: "webex-secret-0001" });
    const noconn = await plat.PLATFORMS.webex.createLink(ctx, input, (() => assert.fail("no call without a connection")) as unknown as typeof fetch);
    assert.ok(!noconn.ok && noconn.reason === "needs_connection");
    assert.equal((await integ.testIntegration(ws.id, "webex", (() => assert.fail("no call")) as unknown as typeof fetch, owner.id)).ok, false);
    await db.insert(userConnections).values({ workspaceId: ws.id, userId: owner.id, provider: "webex", accountEmail: owner.email, scopes: [], accessSealed: seal("wt"), refreshSealed: seal("wr"), expiresAt: new Date(Date.now() + 3600_000) });
    const wx = fake((c) => {
      if (c.method === "POST" && c.url === "https://webexapis.com/v1/meetings") return { body: { id: "wm1", webLink: "https://zz.webex.com/meet/wm1" } };
      if (c.method === "GET" && c.url.endsWith("/meetings/wm1")) return { body: { id: "wm1", password: "pw1" } };
      if (c.method === "PUT" && c.url.endsWith("/meetings/wm1")) return { body: {} };
      if (c.method === "DELETE" && c.url.includes("/meetings/wm1")) return { status: 204 };
      if (c.url === "https://webexapis.com/v1/people/me") return { body: { emails: [owner.email] } };
      return undefined;
    });
    const wr = await plat.PLATFORMS.webex.createLink(ctx, { ...input, waitingRoom: true, agenda: "Agenda x" }, wx.f);
    assert.ok(wr.ok && wr.joinUrl === "https://zz.webex.com/meet/wm1" && wr.platformMeetingId === "wm1");
    const created = JSON.parse(wx.calls[0].body);
    assert.deepEqual([created.title, created.enabledJoinBeforeHost, created.sendEmail, created.invitees], ["ZZ call", false, false, undefined]);
    const ref = { externalEventId: null, platformMeetingId: "wm1" };
    assert.deepEqual(await plat.PLATFORMS.webex.updateLink!(ctx, ref, { ...input, title: "Renamed" }, wx.f), { ok: true });
    assert.equal(JSON.parse(wx.calls.find((c) => c.method === "PUT")!.body).password, "pw1");
    assert.deepEqual(await plat.PLATFORMS.webex.cancelLink!(ctx, ref, wx.f), { ok: true });
    assert.equal((await integ.testIntegration(ws.id, "webex", wx.f, owner.id)).ok, true);
    const wbad = fake(() => ({ status: 500 }));
    assert.ok(!(await plat.PLATFORMS.webex.createLink(ctx, input, wbad.f)).ok, "a provider failure is a message, not a throw");

    // Zoom: create with a waiting room, then update and cancel by id.
    await integ.saveIntegration(ws.id, owner.id, "zoom", { accountId: "acct", clientId: "zid", clientSecret: "zoom-secret-0001" });
    const zm = fake((c) => {
      if (c.url.startsWith("https://zoom.us/oauth/token")) return { body: { access_token: "zt" } };
      if (c.method === "POST" && c.url.startsWith("https://api.zoom.us/v2/users/")) return { body: { id: 77, join_url: "https://zoom.us/j/77" } };
      if (c.method === "PATCH" && c.url.includes("/v2/meetings/77")) return { status: 204 };
      if (c.method === "DELETE" && c.url.includes("/v2/meetings/77")) return { status: 204 };
      return undefined;
    });
    const zr = await plat.PLATFORMS.zoom.createLink(ctx, { ...input, waitingRoom: true }, zm.f);
    assert.ok(zr.ok && zr.joinUrl === "https://zoom.us/j/77");
    const zs = JSON.parse(zm.calls.find((c) => c.method === "POST" && c.url.includes("/meetings"))!.body).settings;
    assert.deepEqual([zs.waiting_room, zs.join_before_host], [true, false]);
    const zref = { externalEventId: null, platformMeetingId: "77" };
    assert.deepEqual(await plat.PLATFORMS.zoom.updateLink!(ctx, zref, input, zm.f), { ok: true });
    assert.deepEqual(await plat.PLATFORMS.zoom.cancelLink!(ctx, zref, zm.f), { ok: true });

    // The on/off switch: off hides it from the lists and refuses a link; its keys stay.
    assert.ok((await plat.platformStates(ctx)).some((p) => p.id === "webex"));
    await integ.setEnabled(ws.id, owner.id, "webex", false);
    assert.ok(!(await plat.platformStates(ctx)).some((p) => p.id === "webex"));
    const m0 = (await svc.scheduleMeeting(owner, { title: "ZZ off", startsAt: at.toISOString() })).meetingId;
    const off = await link.attachLink(owner, m0, "webex", wx.f);
    assert.ok(!off.ok && /switched off/.test(off.message));
    assert.ok((await integ.getCredential(ws.id, "webex")) !== null, "keys kept while off");
    await integ.saveIntegration(ws.id, owner.id, "webex", { clientId: "webex-client-id-2" });
    assert.equal((await integ.listIntegrations(ws.id, {})).find((v) => v.id === "webex")!.enabled, false, "saving keys does not switch it back on");
    await integ.setEnabled(ws.id, owner.id, "webex", true);

    // Scheduling: options are stored, a weekly repeat makes one planned meeting each, all on the same link provider call path.
    globalThis.fetch = wx.f;
    const s = await svc.scheduleMeeting(owner, { title: "ZZ weekly", startsAt: at.toISOString(), endsAt: new Date(at.getTime() + 1800_000).toISOString(), platform: "other", customUrl: "https://whereby.com/zz-weekly", options: { waitingRoom: true, reminderMinutes: 15, autoTranscribe: true, dialIn: "+91 80 0000 0000" }, recurrence: { freq: "week", interval: 1, count: 3 } });
    assert.equal("series" in s && s.series.length, 3);
    const rows = await Promise.all(("series" in s ? s.series : []).map(row));
    assert.deepEqual(rows.map((r) => r.platform), ["other", "other", "other"]);
    assert.equal(new Set(rows.map((r) => r.options.seriesId)).size, 1);
    assert.equal(rows[1].heldAt.getTime() - rows[0].heldAt.getTime() > 6.9 * 86_400_000 && rows[1].heldAt.getTime() - rows[0].heldAt.getTime() < 7.1 * 86_400_000, true);
    assert.deepEqual([rows[0].options.reminderMinutes, rows[0].options.autoTranscribe, rows[0].options.dialIn], [15, true, "+91 80 0000 0000"]);
    // The view shows them.
    const v = await svc.getMeeting(owner, rows[0].id);
    assert.deepEqual([v.meeting.dialIn, v.meeting.options.reminderMinutes], ["+91 80 0000 0000", 15]);
    // A Webex meeting on a schedule: link made, then cancel syncs a DELETE to Webex.
    const mw = (await svc.scheduleMeeting(owner, { title: "ZZ webex", startsAt: at.toISOString(), platform: "webex" })).meetingId;
    assert.equal((await row(mw)).platformStatus, "ready");
    await svc.cancelMeeting(owner, mw);
    assert.ok(wx.calls.some((c) => c.method === "DELETE" && c.url.includes("/meetings/wm1")));
    // Reminders: due ones become one Inbox reminder per person, and a repeat tick adds nothing.
    const { meetingReminders } = await import("../../../server/reminders");
    const pg = (globalThis as unknown as { sql: Parameters<typeof meetingReminders>[0] }).sql;
    await meetingReminders(pg);
    await meetingReminders(pg);
    const due = await db.execute(sql`select count(*)::int as n from notifications where workspace_id = ${ws.id} and kind = 'reminder' and page_id = ${rows[0].id}`);
    assert.equal((due as unknown as { n: number }[])[0].n, 0, "15 minutes before a meeting 5 hours away: not yet");
    await db.update(meetings).set({ options: { reminderMinutes: 1440 } }).where(eq(meetings.id, rows[0].id));
    await meetingReminders(pg);
    await meetingReminders(pg);
    const due2 = await db.execute(sql`select count(*)::int as n from notifications where workspace_id = ${ws.id} and kind = 'reminder' and page_id = ${rows[0].id}`);
    assert.equal((due2 as unknown as { n: number }[])[0].n, 1);
    // The record pop-up: with the general setting off, only meetings planned with "Ask me to start transcribing" appear.
    const soon = (await svc.scheduleMeeting(owner, { title: "ZZ soon", startsAt: new Date(Date.now() + 30_000).toISOString(), options: { autoTranscribe: true } })).meetingId;
    const plain = (await svc.scheduleMeeting(owner, { title: "ZZ plain", startsAt: new Date(Date.now() + 30_000).toISOString() })).meetingId;
    const { dueRecordPrompts } = await import("./calendar");
    assert.deepEqual((await dueRecordPrompts(owner, new Date(), { onlyAuto: true })).map((p) => p.id), [soon]);
    assert.deepEqual((await dueRecordPrompts(owner)).map((p) => p.id).sort(), [soon, plain].sort());
    // An in-person meeting with a place and no link.
    const mi = (await svc.scheduleMeeting(owner, { title: "ZZ room", startsAt: at.toISOString(), mode: "in_person", location: "Boardroom 2" })).meetingId;
    assert.deepEqual([(await row(mi)).platform, (await row(mi)).location], ["none", "Boardroom 2"]);
    // In person never gets a link, even when a platform is sent (Start and Schedule).
    const mp = (await svc.scheduleMeeting(owner, { title: "ZZ room 2", startsAt: at.toISOString(), mode: "in_person", platform: "jitsi" })).meetingId;
    assert.equal((await row(mp)).platform, "none");
    const st = await svc.startMeeting(owner, { title: "ZZ in person", mode: "in_person", language: "en", platform: "jitsi", consent: true });
    assert.ok(st.link === null && (await row(st.meetingId)).platform === "none");
  } finally {
    globalThis.fetch = realFetch;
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
