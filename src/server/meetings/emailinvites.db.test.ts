/*
 * Email invitations against Postgres: Calendar is always written with sendUpdates=none; with the option on PBS sends the
 * invitation, update (SEQUENCE+1) and cancellation itself through the Gmail API as the organiser; off, no mail; a connection
 * without gmail.send is refused with "Reconnect Google". Google is a stub fetch. Run:
 *   pnpm tsx --env-file=.env --test src/server/meetings/emailinvites.db.test.ts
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
/** A Google Calendar stand-in: events are looked up by id; `state` decides what GET says; `failPatch` makes PATCH answer 500. */
function fakeGoogle() {
  const calls: Call[] = [];
  const g = { calls, failPatch: false, state: new Map<string, unknown>() };
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ method, url: u, body: String(init?.body ?? "") });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (u.startsWith("https://oauth2.googleapis.com/token")) return json({ access_token: "at", expires_in: 3600 });
    if (u.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/messages/send")) return json({ id: "m1" });
    const ev = /\/events\/([^?]+)/.exec(u)?.[1];
    if (method === "POST") return json({ id: `ev${calls.length}`, iCalUID: `uid${calls.length}@google.com`, sequence: 0, hangoutLink: `https://meet.google.com/zz-${calls.length}`, conferenceData: { conferenceId: `c${calls.length}` } });
    if (method === "PATCH") return g.failPatch ? json({}, 500) : json({ id: ev, iCalUID: `uid-${ev}@google.com`, sequence: 1, hangoutLink: "https://meet.google.com/zz-patched" });
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (method === "GET" && ev) {
      const s = g.state.get(decodeURIComponent(ev));
      const at = new Date(Date.now() + 3 * 3600_000).toISOString();
      return s === "deleted" ? json({}, 404) : json(s ?? { id: ev, status: "confirmed", iCalUID: `uid-${ev}@google.com`, sequence: 1, summary: "ZZ meeting", start: { dateTime: at, timeZone: "UTC" }, end: { dateTime: at, timeZone: "UTC" }, attendees: [{ email: "boss@example.com", self: true, organizer: true }, { email: "guest@example.org" }] });
    }
    throw new Error(`unexpected ${method} ${u}`);
  }) as typeof fetch;
  return { ...g, f, calls, set: (id: string, v: unknown) => g.state.set(id, v), fail: (v: boolean) => (g.failPatch = v) };
}

test("email invitations: Gmail sends REQUEST, update and CANCEL as the organiser; Calendar always sendUpdates=none", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const cal = await import("./calendar");
  const integ = await import("../integrations");
  const { seal } = await import("../secret-box");
  const { workspaces, users, meetings, userConnections } = schema;
  const tag = `zz-inv-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "admin" | "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const owner = await person("Owner", "admin");
    const att = await person("Attendee", "member");
    await integ.saveIntegration(ws.id, owner.id, "google", { clientId: "cid.apps.example", clientSecret: "gsecret-value-0001" });
    await db.insert(userConnections).values({ workspaceId: ws.id, userId: owner.id, provider: "google", accountEmail: owner.email, scopes: ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/gmail.send"], accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000) });
    const g = fakeGoogle();
    globalThis.fetch = g.f;
    const at = new Date(Date.now() + 3 * 3600_000);
    const sched = async (title: string, options: Record<string, unknown>) =>
      (await svc.scheduleMeeting(owner, { title, platform: "google_meet", startsAt: at.toISOString(), endsAt: new Date(at.getTime() + 1800_000).toISOString(), attendees: [{ userId: att.id }, { name: "Client Co", email: `client-${tag}@example.org` }], options })).meetingId;
    const run = async (on: boolean) => {
      const from = g.calls.length;
      const calls = () => g.calls.slice(from);
      const id = await sched(`ZZ ${tag} ${on}`, on ? { emailInvites: true } : {});
      const post = calls().find((c) => c.method === "POST" && c.url.includes("/events"))!;
      assert.match(post.url, /sendUpdates=none/);
      const emails = (JSON.parse(post.body).attendees as { email: string }[]).map((a) => a.email).sort();
      assert.deepEqual(emails, [att.email, `client-${tag}@example.org`].sort());
      assert.equal((await db.select().from(meetings).where(eq(meetings.id, id)))[0].options.emailInvites, on ? true : undefined);
      const evId = (await db.select().from(meetings).where(eq(meetings.id, id)))[0].externalEventId!;
      const mails = () => calls().filter((c) => c.url.includes("gmail.googleapis.com"));
      const ics = (c: Call) => {
        const msg = Buffer.from(JSON.parse(c.body).raw, "base64url").toString();
        return { msg, ics: [...msg.matchAll(/Content-Type: text\/calendar[^\r\n]*\r\n[^\r\n]*\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n/g)].map((m) => Buffer.from(m[1].replace(/\s/g, ""), "base64").toString().replace(/\r\n /g, ""))[0] ?? "" };
      };
      if (!on) assert.equal(mails().length, 0);
      else {
        assert.equal(mails().length, 1);
        const { msg, ics: cal } = ics(mails()[0]);
        assert.match(msg, new RegExp(`^From: ${owner.email}\\r\\nTo: ${emails.join(", ").replace(/[.+]/g, "\\$&")}\\r\\n`));
        assert.match(cal, /METHOD:REQUEST/);
        assert.match(cal, new RegExp(`UID:uid${post ? g.calls.indexOf(post) + 1 : 0}@google.com`));
        assert.match(cal, new RegExp(`ORGANIZER:mailto:${owner.email}`));
        for (const e of emails) assert.ok(cal.includes(`mailto:${e}`));
      }
      await svc.updateMeetingDetails(owner, id, { heldAt: new Date(at.getTime() + 3600_000).toISOString(), scheduledEnd: new Date(at.getTime() + 5400_000).toISOString() });
      const patch = calls().find((c) => c.method === "PATCH")!;
      assert.match(patch.url, new RegExp(`/events/${evId}\\?sendUpdates=none`));
      if (on) {
        assert.deepEqual((JSON.parse(patch.body).attendees as { email: string }[]).map((a) => a.email).sort(), emails);
        assert.equal(mails().length, 2);
        const up = ics(mails()[1]).ics;
        assert.match(up, /METHOD:REQUEST/);
        assert.match(up, /SEQUENCE:1/); // the number Google holds after the change
        assert.match(up, new RegExp(`UID:uid-${evId}@google.com`));
      } else assert.ok(!patch.body.includes("attendees"));
      await svc.cancelMeeting(owner, id);
      assert.match(calls().find((c) => c.method === "DELETE")!.url, new RegExp(`/events/${evId}\\?sendUpdates=none`));
      if (on) {
        assert.equal(mails().length, 3);
        const { msg, ics: cx } = ics(mails()[2]);
        assert.match(cx, /METHOD:CANCEL/);
        assert.match(cx, /STATUS:CANCELLED/);
        assert.match(msg, /\r\nTo: guest@example.org\r\n/);
      } else assert.equal(mails().length, 0);
    };
    await run(true);
    await run(false);

    // One-off "Send invitation" on an existing meeting, then a connection that lacks gmail.send.
    const id2 = await sched(`ZZ ${tag} resend`, {});
    const from = g.calls.length;
    assert.deepEqual(await cal.sendInvitation(owner, id2), { sent: 2 });
    const sent = g.calls.slice(from);
    assert.equal(sent.filter((c) => c.url.includes("gmail.googleapis.com")).length, 1);
    assert.match(sent.find((c) => c.method === "PATCH")!.url, /sendUpdates=none/);
    // The guest list changes, so Google's number (1) goes up: above any cancellation a guest holds.
    assert.equal(JSON.parse(sent.find((c) => c.method === "PATCH")!.body).sequence, 2);
    // Adding or removing an attendee later puts the new guest list on the event: sendUpdates=none, no mail at all.
    const late = await person("Late", "member");
    const peopleSvc = await import("./people");
    const b4 = g.calls.length;
    await peopleSvc.addAttendees(owner, id2, { userIds: [late.id] });
    const add = g.calls.slice(b4);
    assert.equal(add.length > 0 && add.every((c) => !c.url.includes("gmail")), true);
    const pa = add.find((c) => c.method === "PATCH")!;
    assert.match(pa.url, /sendUpdates=none/);
    assert.equal(JSON.parse(pa.body).sequence, 2);
    assert.ok((JSON.parse(pa.body).attendees as { email: string }[]).some((a) => a.email === late.email));
    const lateRow = (await db.select().from(schema.meetingAttendees).where(eq(schema.meetingAttendees.userId, late.id)))[0];
    const b5 = g.calls.length;
    await peopleSvc.removeAttendee(owner, id2, lateRow.id);
    const pr = g.calls.slice(b5).find((c) => c.method === "PATCH")!;
    assert.ok(!(JSON.parse(pr.body).attendees as { email: string }[]).some((a) => a.email === late.email));
    assert.equal(g.calls.slice(b5).some((c) => c.url.includes("gmail")), false);
    await db.update(userConnections).set({ scopes: ["https://www.googleapis.com/auth/calendar.events"] }).where(eq(userConnections.userId, owner.id));
    await assert.rejects(cal.sendInvitation(owner, id2), /Reconnect Google to send invitations from your email/);
    const before = g.calls.length;
    const r = await svc.scheduleMeeting(owner, { title: `ZZ ${tag} noscope`, platform: "google_meet", startsAt: at.toISOString(), endsAt: new Date(at.getTime() + 1800_000).toISOString(), attendees: [{ name: "Client Co", email: `client-${tag}@example.org` }], options: { emailInvites: true } });
    assert.deepEqual(r.link, { ok: false, message: "Reconnect Google to send invitations from your email" });
    assert.ok(!g.calls.slice(before).some((c) => c.url.includes("/events") || c.url.includes("gmail")), "nothing is created or sent without the scope");
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, r.meetingId)))[0].platformStatus, "needs_connection");
  } finally {
    globalThis.fetch = realFetch;
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'recordingId' in (select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${ws.id}) or payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from user_connections where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from integration_credentials where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
