/*
 * 7.3 PRD gaps: a notes-only meeting is summarized and ends ready (MT-3/4/14), "Try again" on a failed upload (MT-8),
 * the warning 10 minutes before the longest recording time (MT-6/7). Throwaway workspace, fake Claude (no key).
 * Run: pnpm exec tsx --env-file=.env --test src/server/meetings/gaps.db.test.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
process.env.MEETINGS_LIVE_TRANSCRIPT = "1"; // these checks are about the live transcript path
process.env.ANTHROPIC_API_KEY = "test-key";
process.env.COLLAB_SECRET ??= "y".repeat(40);

const asked: string[] = [];
const claude = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const j = JSON.parse(body);
    asked.push(String(j.messages[0].content));
    const input = { title: "Notes only", headlines: [{ heading: "Ship on Monday", bullets: [{ text: "Banner first", segment_ids: [] }] }], open_questions: [], discussion: [], decisions: [], action_items: [{ text: "Send the banner", owner_name: null, due_text: null, due_date: null, segment_ids: [] }] };
    const json = JSON.stringify(input);
    const ev = (type: string, d: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" }).end(
      ev("message_start", { message: { usage: { input_tokens: 10 } } }) +
        ev("content_block_start", { index: 0, content_block: { type: "tool_use", name: "submit_meeting_notes", input: {} } }) +
        ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: json } }) +
        ev("content_block_stop", { index: 0 }) +
        ev("message_delta", { usage: { output_tokens: 5 } }),
    );
  });
});
let collab: { destroy(): Promise<void> } | null = null;
before(async () => {
  if (skip) return;
  const { Server } = await import("@hocuspocus/server");
  const Y = await import("yjs");
  const { db } = await import("../db");
  const server = new Server({
    port: 19_000 + Math.floor(Math.random() * 900),
    address: "127.0.0.1",
    quiet: true,
    debounce: 50,
    async onLoadDocument({ documentName, document }) {
      const r = await db.execute<{ state: Buffer }>(sql`select state from page_docs where page_id = ${documentName}`);
      if (r[0]) Y.applyUpdate(document, new Uint8Array(r[0].state));
      return document;
    },
    async onStoreDocument({ documentName, document }) {
      const state = Buffer.from(Y.encodeStateAsUpdate(document));
      await db.execute(sql`insert into page_docs (page_id, state, updated_at) values (${documentName}, ${state}, now()) on conflict (page_id) do update set state = excluded.state`);
    },
  });
  await server.listen();
  collab = server;
  process.env.NEXT_PUBLIC_COLLAB_URL = `ws://127.0.0.1:${server.address.port}`;
  await new Promise<void>((r) => claude.listen(0, "127.0.0.1", r));
  const a = claude.address();
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}/v1/messages`;
});
after(async () => {
  await collab?.destroy();
  claude.close();
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("notes-only summary, upload try again, max-length warning", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sum = await import("./summary");
  const jobs = await import("./jobs");
  const { drain } = await import("../../../server/meetings-worker");
  const { workspaces, users, meetings, recordings, notifications, meetingJobs, meetingNotes, meetingSummaries } = schema;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-gaps-${Date.now()}` }).returning();
  process.env.MEETINGS_JOBS_WORKSPACE = ws.id; // drain() takes only this test's jobs
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${ws.id.slice(0, 6)}@example.com`, name: "Owner", role: "member" }).returning();
    const row = async (id: string) => (await db.select().from(meetings).where(eq(meetings.id, id)))[0];
    const base = { language: "en" as const, attendees: [], consent: true as const };

    // 1. Notes only: nothing typed, nothing to summarize; typed notes are summarized and the meeting ends ready.
    const no = await svc.startMeeting(owner, { ...base, mode: "notes_only", title: "ZZ gaps notes only", platform: null });
    assert.deepEqual(await sum.requestSummary(owner, no.meetingId, "regenerate"), { status: "not_recorded" });
    await svc.saveMyNotes(owner, no.meetingId, 1, [{ id: "n1", type: "paragraph", props: {}, content: [{ type: "text", text: "Ship on Monday, banner first", styles: {} }], children: [] }]);
    assert.equal((await sum.requestSummary(owner, no.meetingId, "regenerate")).status, "queued");
    for (let i = 0; i < 10 && (await row(no.meetingId)).summaryStatus !== "ready"; i++) {
      await db.update(meetingJobs).set({ runAt: new Date() }).where(eq(meetingJobs.status, "queued"));
      await drain();
    }
    const m = await row(no.meetingId);
    assert.equal(m.summaryStatus, "ready");
    assert.equal(m.status, "ready");
    assert.match(asked.at(-1)!, /submit_meeting_notes/);
    assert.equal((await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, no.meetingId))).length, 1);
    // Enhance works on notes alone too (queues; the job needs no transcript).
    const [n] = await db.select().from(meetingNotes).where(eq(meetingNotes.meetingId, no.meetingId));
    assert.ok(n);
    assert.deepEqual(await sum.requestEnhance(owner, no.meetingId), { status: "queued" });

    // 2. Upload Try again: a failed upload restarts from the stored file.
    const up = await svc.startRecordingUpload(owner, { ...base, sourceName: "zz.mp3", sizeBytes: 1000, heldAt: new Date(Date.now() - 3600_000).toISOString(), title: "ZZ gaps upload" });
    const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, up.meetingId));
    await db.update(recordings).set({ status: "failed" }).where(eq(recordings.id, rec.id));
    await db.update(meetings).set({ status: "failed", failureReason: "The speech service couldn't transcribe this file: down" }).where(eq(meetings.id, up.meetingId));
    await svc.completeRecordingUpload(owner, rec.id);
    const um = await row(up.meetingId);
    assert.equal(um.status, "processing");
    assert.equal(um.failureReason, null);
    assert.equal((await db.select().from(recordings).where(eq(recordings.id, rec.id)))[0].status, "finalizing");
    assert.ok((await db.select().from(meetingJobs).where(and(eq(meetingJobs.kind, "transcribe_upload"), sql`${meetingJobs.payload}->>'recordingId' = ${rec.id}`))).length);

    // 3. Max length: one warning 10 minutes before the limit, none twice, none for a short meeting.
    const live = await svc.startMeeting(owner, { ...base, mode: "in_person", title: "ZZ gaps long" });
    const start = new Date(Date.now() - 100 * 60_000);
    await db.update(recordings).set({ startedAt: start }).where(eq(recordings.meetingId, live.meetingId));
    await db.update(meetings).set({ lastHeartbeatAt: new Date() }).where(eq(meetings.id, live.meetingId));
    const { settings } = await (await import("./core")).workspaceMeta(ws.id);
    const warnAt = (settings.maxMeetingMinutes - 10) * 60_000;
    const warns = async () => (await db.select().from(notifications).where(and(eq(notifications.pageId, live.meetingId), eq(notifications.sourceId, `meeting-maxwarn:${live.meetingId}`)))).length;
    const early = new Date(start.getTime() + warnAt - 60_000);
    await db.update(meetings).set({ lastHeartbeatAt: early }).where(eq(meetings.id, live.meetingId));
    await jobs.staleMeetingCheck(early, ws.id);
    assert.equal(await warns(), 0);
    const at = new Date(start.getTime() + warnAt + 30_000);
    await db.update(meetings).set({ lastHeartbeatAt: at }).where(eq(meetings.id, live.meetingId));
    await jobs.staleMeetingCheck(at, ws.id);
    await jobs.staleMeetingCheck(at, ws.id);
    assert.equal(await warns(), 1);
    assert.equal((await row(live.meetingId)).status, "recording"); // still going: only warned
  } finally {
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch(() => undefined);
    delete process.env.MEETINGS_JOBS_WORKSPACE;
  }
});
