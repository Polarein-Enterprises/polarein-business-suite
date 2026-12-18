/*
 * 7.3 meeting lifecycle (docs/meetings/LIFECYCLE.md): every transition, in a throwaway workspace that is deleted after.
 * Skipped without DATABASE_URL; run with pnpm exec tsx --env-file=.env --test src/server/meetings/lifecycle.db.test.ts.
 * The browser-side cases (picker cancelled, capture error, mic only) never reach the server as a stop: the meeting
 * simply keeps recording, which is what the "capture failure leaves it recording" case below asserts.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
process.env.COLLAB_SECRET ??= "y".repeat(40);

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("every lifecycle transition", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sum = await import("./summary");
  const jobs = await import("./jobs");
  const { workspaces, users, meetings, recordings, transcripts, recordingChunks, meetingSummaries } = schema;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-life-${Date.now()}` }).returning();
  process.env.MEETINGS_JOBS_WORKSPACE = ws.id;
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${ws.id.slice(0, 6)}@example.com`, name: "Owner", role: "member" }).returning();
    const row = async (id: string) => (await db.select().from(meetings).where(eq(meetings.id, id)))[0];
    const link = (id: string) => db.update(meetings).set({ platform: "other", platformStatus: "ready", joinUrl: "https://meet.example.com/zz-life" }).where(eq(meetings.id, id));
    const base = { language: "en" as const, attendees: [], consent: true as const };
    /** One safety-copy piece, so the stop has audio to process. */
    const addAudio = async (recordingId: string) => db.insert(recordingChunks).values({ recordingId, channel: "mic", seq: 0, startMs: 0, durationMs: 1000, mime: "audio/webm", sizeBytes: 1, sha256: "x", storageKey: "zz/none" });

    // In person: mic only, no link, live at once.
    const ip = await svc.startMeeting(owner, { ...base, mode: "in_person", title: "ZZ life in person" });
    let m = await row(ip.meetingId);
    assert.equal(m.status, "recording");
    assert.ok(m.startedAt && !m.endedAt);
    assert.equal(m.platform, "none");
    assert.equal(m.joinUrl, null);

    // Stop with no audio (picker cancel / capture error / mic-only never reach the server as a stop, so this is the
    // "ended with nothing" case): Not recorded, never a fake ready, no summary queued or failed.
    assert.deepEqual(await svc.stopMeeting(owner, ip.meetingId), { already: false, notRecorded: true });
    m = await row(ip.meetingId);
    assert.equal(m.status, "not_recorded");
    assert.ok(m.startedAt && m.endedAt);
    assert.equal(m.summaryStatus, "none");
    assert.equal((await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, ip.meetingId))).length, 0);
    assert.equal((await db.select().from(recordings).where(eq(recordings.meetingId, ip.meetingId))).length, 0);
    assert.deepEqual(await sum.requestSummary(owner, ip.meetingId, "regenerate"), { status: "not_recorded" });
    assert.equal((await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, ip.meetingId))).length, 0);
    assert.equal((await svc.stopMeeting(owner, ip.meetingId)).already, true);

    // The retry: Start recording on a Not recorded meeting goes live again (same flow as a planned one).
    await svc.beginScheduledMeeting(owner, ip.meetingId, { mode: "in_person", consent: true });
    m = await row(ip.meetingId);
    assert.equal(m.status, "recording");
    assert.equal(m.endedAt, null);
    assert.equal((await db.select().from(recordings).where(eq(recordings.meetingId, ip.meetingId))).length, 1);

    // Capture failure / picker cancel / mic only: nothing is sent to the server, the meeting stays recording.
    await svc.heartbeatMeeting(ip.meetingId);
    assert.equal((await row(ip.meetingId)).status, "recording");

    // Stop with audio: stopped, transcript kept, processing (summary queued only when a key exists).
    const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, ip.meetingId));
    await addAudio(rec.id);
    assert.deepEqual(await svc.stopMeeting(owner, ip.meetingId), { already: false, notRecorded: false });
    m = await row(ip.meetingId);
    assert.equal(m.status, "processing");
    assert.ok(m.endedAt);
    assert.equal(m.stoppedReason, "user");
    assert.equal((await db.select().from(transcripts).where(eq(transcripts.meetingId, ip.meetingId))).length, 1);

    // Heartbeat loss: with audio -> processing (auto_stale); without -> Not recorded.
    const [other] = await db.insert(users).values({ workspaceId: ws.id, email: `other-${ws.id.slice(0, 6)}@example.com`, name: "Other", role: "member" }).returning();
    const live = async (who: typeof owner, title: string) => {
      const r = await svc.startMeeting(who, { ...base, mode: "in_person", title });
      await db.update(meetings).set({ lastHeartbeatAt: new Date(Date.now() - 20 * 60_000) }).where(eq(meetings.id, r.meetingId));
      return r;
    };
    const lost = await live(owner, "ZZ life lost with audio");
    await addAudio(lost.recordingId!);
    const lostEmpty = await live(other, "ZZ life lost empty");
    await jobs.staleMeetingCheck(undefined, ws.id);
    assert.equal((await row(lost.meetingId)).status, "processing");
    assert.equal((await row(lost.meetingId)).stoppedReason, "auto_stale");
    assert.equal((await row(lostEmpty.meetingId)).status, "not_recorded");

    // Notes only: Not recorded from the start, no recording, never a summary.
    const no = await svc.startMeeting(owner, { ...base, mode: "notes_only", title: "ZZ life notes only", platform: null });
    m = await row(no.meetingId);
    assert.equal(m.status, "not_recorded");
    assert.equal(no.recordingId, null);
    assert.deepEqual(await sum.requestSummary(owner, no.meetingId, "regenerate"), { status: "not_recorded" });

    // Online start now: the link is made with the meeting; live with the microphone; the link stays visible in every state.
    const on = await svc.startMeeting(owner, { ...base, mode: "online", title: "ZZ life online", platform: "other", customUrl: "https://meet.example.com/zz-life-online" });
    assert.deepEqual(on.link, { ok: true, joinUrl: "https://meet.example.com/zz-life-online" });
    const seen: string[] = [];
    const url = async () => (await svc.getMeeting(owner, on.meetingId)).meeting.joinUrl;
    seen.push((await row(on.meetingId)).status, String(await url()));
    await svc.stopMeeting(owner, on.meetingId); // nothing captured
    seen.push((await row(on.meetingId)).status, String(await url()));
    await svc.beginScheduledMeeting(owner, on.meetingId, { mode: "online", consent: true });
    assert.equal((await row(on.meetingId)).mode, "online");
    await addAudio((await db.select().from(recordings).where(eq(recordings.meetingId, on.meetingId)))[0].id);
    await svc.stopMeeting(owner, on.meetingId);
    seen.push((await row(on.meetingId)).status, String(await url()));
    const u = "https://meet.example.com/zz-life-online";
    assert.deepEqual(seen, ["recording", u, "not_recorded", u, "processing", u]);
    await db.update(meetings).set({ status: "ready" }).where(eq(meetings.id, on.meetingId));
    assert.equal(await url(), u);

    // Schedule for later: link visible; starting later is the same Start flow; cancel only while planned.
    const sc = await svc.scheduleMeeting(owner, { title: "ZZ life later", startsAt: new Date(Date.now() + 3600_000).toISOString(), attendees: [], platform: "other", customUrl: "https://meet.example.com/zz-life-later" });
    assert.equal((await svc.getMeeting(owner, sc.meetingId)).meeting.joinUrl, "https://meet.example.com/zz-life-later");
    assert.equal((await row(sc.meetingId)).status, "scheduled");
    await svc.beginScheduledMeeting(owner, sc.meetingId, { mode: "online", consent: true });
    m = await row(sc.meetingId);
    assert.equal(m.status, "recording");
    assert.ok(m.startedAt);
    await assert.rejects(svc.cancelMeeting(owner, sc.meetingId), /planned/);
    await svc.stopMeeting(owner, sc.meetingId);
    assert.equal((await row(sc.meetingId)).status, "not_recorded");
    assert.ok((await row(sc.meetingId)).endedAt);
    assert.equal((await svc.getMeeting(owner, sc.meetingId)).meeting.joinUrl, "https://meet.example.com/zz-life-later");

    const cx = await svc.scheduleMeeting(owner, { title: "ZZ life cancelled", startsAt: new Date(Date.now() + 7200_000).toISOString(), attendees: [] });
    await svc.cancelMeeting(owner, cx.meetingId);
    assert.equal((await row(cx.meetingId)).status, "cancelled");
    await assert.rejects(svc.beginScheduledMeeting(owner, cx.meetingId, { mode: "in_person", consent: true }));

    // Upload: processing at once (its transcript decides ready or failed), never "not recorded".
    const up = await svc.startRecordingUpload(owner, { title: "ZZ life upload", sourceName: "zz.ogg", sizeBytes: 10, heldAt: new Date().toISOString(), kind: "upload", language: "en", consent: true });
    assert.equal((await row(up.meetingId)).status, "processing");
    await link(up.meetingId);
    assert.equal((await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, up.meetingId))).length, 0);
  } finally {
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch(() => undefined);
  }
});
