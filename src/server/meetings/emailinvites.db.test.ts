/*
 * Email invitations against Postgres: with the option on, a Google Meet event carries every attendee's email and
 * sendUpdates=all on create, patch and delete; off, sendUpdates=none. Google is a stub fetch. Run:
 *   pnpm tsx --env-file=.env --test src/server/meetings/emailinvites.db.test.ts
 */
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
    const ev = /\/events\/([^?]+)/.exec(u)?.[1];
    if (method === "POST") return json({ id: `ev${calls.length}`, hangoutLink: `https://meet.google.com/zz-${calls.length}`, conferenceData: { conferenceId: `c${calls.length}` } });
    if (method === "PATCH") return g.failPatch ? json({}, 500) : json({ id: ev });
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (method === "GET" && ev) {
      const s = g.state.get(decodeURIComponent(ev));
      return s === "deleted" ? json({}, 404) : json(s ?? { id: ev, status: "confirmed" });
    }
    throw new Error(`unexpected ${method} ${u}`);
  }) as typeof fetch;
  return { ...g, f, calls, set: (id: string, v: unknown) => g.state.set(id, v), fail: (v: boolean) => (g.failPatch = v) };
}

test("email invitations: sendUpdates=all with every attendee when on, none when off", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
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
    await db.insert(userConnections).values({ workspaceId: ws.id, userId: owner.id, provider: "google", accountEmail: owner.email, scopes: ["calendar.events"], accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000) });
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
      const want = on ? "all" : "none";
      assert.match(post.url, new RegExp(`sendUpdates=${want}`));
      const emails = (JSON.parse(post.body).attendees as { email: string }[]).map((a) => a.email).sort();
      assert.deepEqual(emails, [att.email, `client-${tag}@example.org`].sort());
      assert.equal((await db.select().from(meetings).where(eq(meetings.id, id)))[0].options.emailInvites, on ? true : undefined);
      const evId = (await db.select().from(meetings).where(eq(meetings.id, id)))[0].externalEventId!;
      await svc.updateMeetingDetails(owner, id, { heldAt: new Date(at.getTime() + 3600_000).toISOString(), scheduledEnd: new Date(at.getTime() + 5400_000).toISOString() });
      const patch = calls().find((c) => c.method === "PATCH")!;
      assert.match(patch.url, new RegExp(`/events/${evId}\\?sendUpdates=${want}`));
      if (on) assert.deepEqual((JSON.parse(patch.body).attendees as { email: string }[]).map((a) => a.email).sort(), emails);
      else assert.ok(!patch.body.includes("attendees"));
      await svc.cancelMeeting(owner, id);
      assert.match(calls().find((c) => c.method === "DELETE")!.url, new RegExp(`/events/${evId}\\?sendUpdates=${want}`));
    };
    await run(true);
    await run(false);
  } finally {
    globalThis.fetch = realFetch;
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'recordingId' in (select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${ws.id}) or payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from audit_log where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from user_connections where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from integration_credentials where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
