/*
 * 7.3 phase F against Postgres: provider events follow a planned meeting (update, cancel, deleted or declined there),
 * the "record this?" prompt, calendar_event contexts refused until 7.4, speaker search, the PDF export's scope, MT-19 Ask,
 * and the phone stub. Every provider call goes to a stub fetch. Skipped without DATABASE_URL; run:
 *   pnpm tsx --env-file=.env --test src/server/meetings/calendar.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import { createRequire } from "node:module";

// The lists name only pages the reader may open (pages.ts, which is the web app's: "server-only").
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
req.cache[req.resolve("server-only")] = { id: "server-only", filename: "server-only", loaded: true, exports: {} } as never;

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

test("phase F: provider events, record prompt, contexts, speaker search, export scope, ask", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const link = await import("./link");
  const cal = await import("./calendar");
  const integ = await import("../integrations");
  const sharing = await import("./sharing");
  const exp = await import("./export");
  const askm = await import("./ask");
  const { seal } = await import("../secret-box");
  const { workspaces, users, meetings, userConnections } = schema;
  const tag = `zz-cal-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "owner" | "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\s/g, "")}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const owner = await person("Owner", "admin");
    const att = await person("Attendee", "member");
    const outsider = await person("Outsider", "member");
    const client = await person("Client Guest", "guest");
    await integ.saveIntegration(ws.id, owner.id, "google", { clientId: "cid.apps.example", clientSecret: "gsecret-value-0001" });
    await db.insert(userConnections).values({ workspaceId: ws.id, userId: owner.id, provider: "google", accountEmail: owner.email, scopes: ["calendar.events"], accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000) });
    const hours = (n: number) => new Date(Date.now() + n * 3600_000);
    const sched = async (title: string, at: Date, extra: Record<string, unknown> = {}) => (await svc.scheduleMeeting(owner, { title, startsAt: at.toISOString(), endsAt: new Date(at.getTime() + 1800_000).toISOString(), attendees: [{ userId: att.id }], ...extra })).meetingId;
    const row = async (id: string) => (await db.select().from(meetings).where(eq(meetings.id, id)))[0];
    const g = fakeGoogle();

    // 1. A Meet meeting writes a Calendar event (sendUpdates=none, no attendee list sent as emails); reschedule and rename patch it.
    const m1 = await sched(`ZZ ${tag} one`, hours(3));
    const made = await link.attachLink(owner, m1, "google_meet", g.f);
    assert.ok(made.ok && made.externalEventId);
    const evId = (await row(m1)).externalEventId!;
    globalThis.fetch = g.f;
    await svc.updateMeetingDetails(owner, m1, { heldAt: hours(5).toISOString(), scheduledEnd: hours(5.5).toISOString() });
    const patch = g.calls.find((c) => c.method === "PATCH")!;
    assert.match(patch.url, new RegExp(`/events/${evId}\\?sendUpdates=none`));
    assert.match(patch.body, /dateTime/);
    assert.ok(!patch.body.includes("attendees"), "attendees are never re-sent");
    await svc.updateMeetingDetails(owner, m1, { title: `ZZ ${tag} renamed` });
    assert.match(g.calls.filter((c) => c.method === "PATCH").at(-1)!.body, /renamed/);
    // A change that isn't time or title (agenda) doesn't call the provider.
    const before = g.calls.length;
    await svc.updateMeetingDetails(owner, m1, { agenda: "x" });
    assert.equal(g.calls.length, before);
    // The provider failing never loses the change; the meeting says what wasn't updated.
    g.fail(true);
    await svc.updateMeetingDetails(owner, m1, { heldAt: hours(6).toISOString(), scheduledEnd: hours(6.5).toISOString() });
    assert.equal((await row(m1)).heldAt.getTime() > Date.now() + 5.5 * 3600_000, true);
    assert.match((await row(m1)).platformError ?? "", /changed here but not there/);
    g.fail(false);
    await svc.updateMeetingDetails(owner, m1, { heldAt: hours(7).toISOString(), scheduledEnd: hours(7.5).toISOString() });
    assert.equal((await row(m1)).platformError, null, "a later good sync clears the note");

    // 2. Cancel deletes the event (sendUpdates=none); the meeting row is cancelled either way.
    await svc.cancelMeeting(owner, m1);
    const del = g.calls.find((c) => c.method === "DELETE")!;
    assert.match(del.url, new RegExp(`/events/${evId}\\?sendUpdates=none`));
    assert.equal((await row(m1)).status, "cancelled");

    // 3. Deleted or declined on Google: the meeting here is cancelled, and Google isn't asked to delete it again.
    const mk = async (n: string) => {
      const id = await sched(`ZZ ${tag} ${n}`, hours(2));
      await link.attachLink(owner, id, "google_meet", g.f);
      return id;
    };
    const gone = await mk("gone"), declined = await mk("declined"), active = await mk("active");
    g.set((await row(gone)).externalEventId!, "deleted");
    g.set((await row(declined)).externalEventId!, { status: "confirmed", attendees: [{ self: true, responseStatus: "declined" }] });
    const dels = g.calls.filter((c) => c.method === "DELETE").length;
    const cancelled = await cal.pullEventStates(owner, g.f);
    assert.deepEqual(new Set(cancelled), new Set([gone, declined]));
    assert.deepEqual([(await row(gone)).status, (await row(declined)).status, (await row(active)).status], ["cancelled", "cancelled", "scheduled"]);
    assert.equal(g.calls.filter((c) => c.method === "DELETE").length, dels);

    // 4. MT-18: only the owner's planned meetings starting within a minute (or just started), never cancelled or trashed ones.
    const soon = await sched(`ZZ ${tag} soon`, new Date(Date.now() + 30_000));
    const started = await sched(`ZZ ${tag} started`, new Date(Date.now() - 4 * 60_000));
    const old = await sched(`ZZ ${tag} old`, new Date(Date.now() - 30 * 60_000));
    const cx = await sched(`ZZ ${tag} cx`, new Date(Date.now() + 20_000));
    await svc.cancelMeeting(owner, cx);
    assert.deepEqual(new Set((await cal.dueRecordPrompts(owner)).map((p) => p.id)), new Set([soon, started]));
    assert.deepEqual(await cal.dueRecordPrompts(att), []);
    assert.ok(!(await cal.dueRecordPrompts(owner)).some((p) => p.id === old));
    assert.equal((await row(soon)).status, "scheduled", "prompting never starts a recording");

    // 5. calendar_event contexts need 7.4's tables: refused, nothing stored that points nowhere.
    await assert.rejects(sched(`ZZ ${tag} ce`, hours(9), { context: { type: "calendar_event", id: "00000000-0000-4000-8000-000000000001" } }), /Calendar events can't be/);

    // 6. A held meeting with speakers: speaker search finds the line, only where the transcript is in scope.
    const { meetingId: held, recordingId } = await svc.startMeeting(owner, { mode: "in_person", language: "en", title: `ZZ ${tag} held`, attendees: [{ name: "Neha Rao", email: "neha@acme-labs.com" }], consent: true });
    await svc.appendTranscriptSegments(held, recordingId!, "mic", [{ startMs: 1000, endMs: 3000, text: "The banner budget is five lakh", speaker: "speaker_1" }, { startMs: 4000, endMs: 6000, text: "Agreed, ship on Monday", speaker: "speaker_2" }], "live", { mode: "in_person" });
    const neha = (await svc.getMeeting(owner, held)).attendees.find((a) => a.name === "Neha Rao")!;
    await svc.assignSpeaker(owner, held, "speaker_1", neha.id);
    const hit = (await svc.searchMeetings(owner, "Neha")).find((h) => h.id === held)!;
    assert.deepEqual([hit.where, hit.atMs, Boolean(hit.segmentId)], ["Speaker", 1000, true]);
    assert.match(hit.snippet, /^Neha Rao: The banner budget/);
    assert.equal((await svc.searchMeetings(owner, "banner")).find((h) => h.id === held)!.where, "Transcript");
    assert.equal((await svc.searchMeetings(outsider, "Neha")).length, 0);
    await svc.stopMeeting(owner, held);

    // 7. Export holds only what the scope allows: a client with the default scope gets no transcript or notes.
    await sharing.shareMeeting(owner, held, { principals: [{ kind: "user", id: client.id }], level: "view" });
    // The transcript is added only when the person asks for it, and asking never widens the scope.
    assert.ok(!JSON.stringify(await exp.meetingExport(owner, held)).includes("banner budget"));
    const full = await exp.meetingExport(owner, held, { transcript: true });
    assert.ok(JSON.stringify(full).includes("banner budget"));
    const clipped = await exp.meetingExport(client, held, { transcript: true });
    assert.ok(!JSON.stringify(clipped).includes("banner budget") && !clipped.sections.some((s) => s.heading === "Transcript"));
    await assert.rejects(exp.meetingExport(outsider, held), /doesn't exist or you can't open/);

    // 8. Ask: no hit says so; with a hit and no key the passages show with an add-key note; with a key (stub) the answer cites real passages.
    const none = await askm.askMeetings(owner, { question: "what about the zeppelin schedule" });
    assert.deepEqual([none.status, (none as { message: string }).message], ["none", "I couldn't find that in your meetings."]);
    const nokey = await askm.askMeetings(owner, { question: "what is the banner budget" });
    assert.equal(nokey.status, "needs_key");
    assert.ok(nokey.status === "needs_key" && nokey.sources.some((s) => s.meetingId === held && s.segmentId));
    await integ.saveIntegration(ws.id, owner.id, "anthropic", { apiKey: "sk-ant-test-not-real-0001" });
    let sent = "";
    const claude = (async (_u: string | URL, init?: RequestInit) => {
      sent = String(init?.body);
      return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "answer_from_meetings", input: { answer: "The banner budget is five lakh.", citations: [1] } }], usage: {} }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const ans = await askm.askMeetings(owner, { question: "what is the banner budget" }, claude);
    assert.ok(ans.status === "answer" && ans.sources.length === 1 && ans.sources[0].meetingId === held);
    assert.match(sent, /Passages:/);
    const uncited = (async () => new Response(JSON.stringify({ content: [{ type: "tool_use", name: "answer_from_meetings", input: { answer: "Made up.", citations: [] } }] }), { status: 200 })) as unknown as typeof fetch;
    assert.equal((await askm.askMeetings(owner, { question: "what is the banner budget" }, uncited)).status, "none");
    assert.equal((await askm.askMeetings(outsider, { question: "what is the banner budget" }, claude)).status, "none", "other people's meetings are never searched");
    await assert.rejects(askm.askMeetings(client, { question: "what is the banner budget" }, claude), /guests/);
    await db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ meetings: { askEnabled: false } })}::jsonb` }).where(eq(workspaces.id, ws.id));
    await assert.rejects(askm.askMeetings(owner, { question: "what is the banner budget" }, claude), /turned off/);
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
