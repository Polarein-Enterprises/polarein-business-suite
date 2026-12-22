/*
 * 7.3: the only copy of a recording is never lost. A failed transcription keeps the audio and offers Try again; a job
 * that gives up leaves the meeting failed (not "processing" for ever) with its pieces; late pieces from a device that
 * went silent are accepted. Throwaway ZZ workspace, fake speech provider, no Claude. Needs ffmpeg.
 * Run: pnpm exec tsx --env-file=.env --test src/server/meetings/audio-kept.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(tmpdir(), "pbs-audio-kept-"));
process.env.MEETINGS_DATA_DIR = tmp;
delete process.env.MEETINGS_LIVE_TRANSCRIPT;
for (const k of ["SHERPA_SEGMENTATION_MODEL", "SHERPA_EMBEDDING_MODEL", "SHERPA_VAD_MODEL", "ANTHROPIC_API_KEY"]) delete process.env[k];
process.env.PBS_STT_FAKE = "1";
process.env.PBS_STT_POLL_MS = "200";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function load() {
  const { db, schema } = await import("../db");
  return { db, schema, svc: await import("./service"), jobs: await import("./jobs"), worker: await import("../../../server/meetings-worker"), core: await import("./core") };
}
let x: Awaited<ReturnType<typeof load>>;
let ws: { id: string };
let owner: Parameters<Awaited<ReturnType<typeof load>>["svc"]["startMeeting"]>[0];
let bytes: Buffer;

before(async () => {
  if (skip) return;
  x = await load();
  [ws] = await x.db.insert(x.schema.workspaces).values({ name: `ZZ zz-audiokept-${Date.now()}` }).returning();
  process.env.MEETINGS_JOBS_WORKSPACE = ws.id;
  [owner] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `owner-${ws.id.slice(0, 6)}@example.com`, name: "Owner", role: "member" }).returning();
  const file = path.join(tmp, "tone.ogg");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-ac", "1", "-c:a", "libopus", file]);
  bytes = readFileSync(file);
});

after(async () => {
  if (x) {
    await x.db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(x.db, [ws.id]);
    await x.db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await x.db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await x.db.delete(x.schema.users).where(eq(x.schema.users.workspaceId, ws.id)).catch(() => undefined);
    await x.db.delete(x.schema.workspaces).where(eq(x.schema.workspaces.id, ws.id)).catch(() => undefined);
  }
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const meeting = async (id: string) => (await x.db.select().from(x.schema.meetings).where(eq(x.schema.meetings.id, id)))[0];
const recording = async (id: string) => (await x.db.select().from(x.schema.recordings).where(eq(x.schema.recordings.meetingId, id)))[0];
const lines = async (id: string) => (await x.svc.getTranscript(owner, id)).segments.length;

/** A live meeting; its finalize job is left queued (4 s ahead), nothing runs unless the test says so. */
async function start(title: string, mode: "in_person" | "online" = "in_person", who = owner) {
  const r = await x.svc.startMeeting(who, { language: "en", attendees: [], consent: true, mode, title, platform: mode === "online" ? "other" : null, customUrl: mode === "online" ? "https://meet.example.com/zz" : undefined });
  return { id: r.meetingId, rec: r.recordingId! };
}
const piece = (rec: string, seq: number, channel = "mic", who = owner) => {
  const size = Math.ceil(bytes.length / 3);
  const b = new Uint8Array(bytes.subarray(seq * size, (seq + 1) * size));
  return x.svc.uploadRecordingChunk(who, rec, { channel, seq, startMs: seq * 2000, durationMs: 2000, mime: "audio/ogg", sha256: sha(b), bytes: b });
};
const all = async (rec: string, channel = "mic", who = owner) => {
  for (let i = 0; i < 3; i++) await piece(rec, i, channel, who);
};
const due = () => x.db.execute(sql`update meeting_jobs set run_at = now() where status = 'queued' and kind in ('finalize', 'repair_gaps')`);
const runAll = async () => {
  for (let i = 0; i < 4; i++) {
    await due();
    await x.worker.drain();
  }
};

test("a failed transcription keeps the audio; Try again transcribes it and then deletes it", { skip, timeout: 120_000 }, async () => {
  const m = await start("ZZ kept failed");
  await all(m.rec);
  await x.svc.stopMeeting(owner, m.id);
  delete process.env.PBS_STT_FAKE; // the speech engine refuses
  await runAll();
  let rec = await recording(m.id);
  assert.equal((await meeting(m.id)).status, "failed");
  assert.equal(rec.status, "failed");
  assert.ok(rec.finalFiles.mic, "the joined audio is kept");
  assert.ok(existsSync(x.core.storagePath(rec.finalFiles.mic.storage_key)));
  assert.equal(rec.audioDeletedAt, null);

  process.env.PBS_STT_FAKE = "1";
  await x.svc.completeRecordingUpload(owner, m.rec);
  await runAll();
  rec = await recording(m.id);
  assert.equal((await meeting(m.id)).status, "ready");
  assert.equal((await meeting(m.id)).failureReason, null);
  assert.ok((await lines(m.id)) > 0);
  assert.ok(rec.audioDeletedAt, "deleted once transcription succeeded");
});

test("a finalize that gives up fails the meeting, keeps every piece, and a retry keeps the channel joined first", { skip, timeout: 120_000 }, async () => {
  const m = await start("ZZ kept gave up", "online");
  await all(m.rec, "mic");
  await all(m.rec, "tab");
  await x.svc.stopMeeting(owner, m.id);
  const [tab] = await x.db.select().from(x.schema.recordingChunks).where(and(eq(x.schema.recordingChunks.recordingId, m.rec), eq(x.schema.recordingChunks.channel, "tab"), eq(x.schema.recordingChunks.seq, 1)));
  const file = x.core.storagePath(tab.storageKey);
  renameSync(file, `${file}.away`); // finalize throws on the second channel
  await runAll();
  assert.equal((await meeting(m.id)).status, "failed", "not left processing");
  assert.equal((await recording(m.id)).status, "failed");

  renameSync(`${file}.away`, file);
  await x.svc.completeRecordingUpload(owner, m.rec);
  await x.jobs.finalizeRecording(m.rec);
  const rec = await recording(m.id);
  assert.ok(rec.finalFiles.mic && rec.finalFiles.tab, "both channels");
  const gaps = await x.db.select().from(x.schema.recordingGaps).where(eq(x.schema.recordingGaps.recordingId, m.rec));
  assert.equal(gaps.length, 2, "one whole-channel gap each");
  await runAll();
  assert.equal((await meeting(m.id)).status, "ready");
});

test("a meeting stuck processing with no job left is failed by the check", { skip, timeout: 60_000 }, async () => {
  const m = await start("ZZ kept stuck");
  await all(m.rec);
  await x.svc.stopMeeting(owner, m.id);
  await x.db.execute(sql`delete from meeting_jobs where payload->>'recordingId' = ${m.rec}`);
  await x.jobs.staleMeetingCheck(new Date(Date.now() + 2 * 3600_000), ws.id);
  assert.equal((await meeting(m.id)).status, "failed");
  assert.equal((await recording(m.id)).status, "failed");
});

test("pieces from a device that went silent are still taken, also when none had arrived", { skip, timeout: 120_000 }, async () => {
  const silent = () => new Date(Date.now() - 20 * 60_000);
  const some = await start("ZZ kept silent");
  await piece(some.rec, 0);
  const [other] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `other-${ws.id.slice(0, 6)}@example.com`, name: "Other", role: "member" }).returning();
  const none = await start("ZZ kept silent empty", "in_person", other);
  await x.db.update(x.schema.meetings).set({ lastHeartbeatAt: silent() }).where(eq(x.schema.meetings.workspaceId, ws.id));
  await x.jobs.staleMeetingCheck(new Date(), ws.id);
  assert.equal((await meeting(none.id)).status, "not_recorded");
  await x.worker.drain(); // nothing may be due yet: the device gets time to come back

  for (const i of [1, 2]) assert.equal((await piece(some.rec, i)).ok, true);
  await all(none.rec, "mic", other);
  assert.equal((await meeting(none.id)).status, "processing");

  await x.svc.recoverInterruptedMeeting(owner, some.id); // the device has sent all it had
  await x.svc.recoverInterruptedMeeting(other, none.id);
  await x.worker.drain();
  await x.worker.drain();
  for (const m of [some, none]) {
    assert.equal((await meeting(m.id)).status, "ready");
    assert.ok((await x.db.select().from(x.schema.transcripts).where(eq(x.schema.transcripts.meetingId, m.id)))[0].segmentCount > 0);
    assert.ok(((await recording(m.id)).durationMs ?? 0) >= 6000, "the late pieces count");
  }
});

test("a meeting that recorded nothing on a silent device can still be started again", { skip, timeout: 60_000 }, async () => {
  const [third] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `third-${ws.id.slice(0, 6)}@example.com`, name: "Third", role: "member" }).returning();
  const sc = await x.svc.scheduleMeeting(third, { title: "ZZ kept restart", startsAt: new Date(Date.now() + 3600_000).toISOString(), attendees: [] });
  await x.svc.beginScheduledMeeting(third, sc.meetingId, { mode: "in_person", consent: true });
  await x.db.update(x.schema.meetings).set({ lastHeartbeatAt: new Date(Date.now() - 20 * 60_000) }).where(eq(x.schema.meetings.id, sc.meetingId));
  await x.jobs.staleMeetingCheck(new Date(), ws.id);
  await x.svc.beginScheduledMeeting(third, sc.meetingId, { mode: "in_person", consent: true });
  assert.equal((await meeting(sc.meetingId)).status, "recording");
});

const pieces = async (rec: string) => (await x.db.select().from(x.schema.recordingChunks).where(eq(x.schema.recordingChunks.recordingId, rec))).map((c) => `${c.channel}${c.seq}`).sort();
const size = (key: string) => statSync(x.core.storagePath(key)).size;

test("M2: a piece sent again after a half-failed finalize is a duplicate, and the retry keeps the whole channel", { skip, timeout: 120_000 }, async () => {
  const m = await start("ZZ half", "online");
  await all(m.rec, "mic");
  await all(m.rec, "tab");
  await x.svc.stopMeeting(owner, m.id);
  const [tab] = await x.db.select().from(x.schema.recordingChunks).where(and(eq(x.schema.recordingChunks.recordingId, m.rec), eq(x.schema.recordingChunks.channel, "tab"), eq(x.schema.recordingChunks.seq, 1)));
  const file = x.core.storagePath(tab.storageKey);
  renameSync(file, `${file}.x`);
  await assert.rejects(x.jobs.finalizeRecording(m.rec));
  renameSync(`${file}.x`, file);
  const before = size((await recording(m.id)).finalFiles.mic!.storage_key);
  assert.equal((await piece(m.rec, 1, "mic")).duplicate, true);
  await x.jobs.finalizeRecording(m.rec);
  assert.equal(size((await recording(m.id)).finalFiles.mic!.storage_key), before);
  assert.deepEqual(await pieces(m.rec), [], "rows go once the recording is ready");
});

test("M1: a piece that arrives while the channels are being joined is joined too", { skip, timeout: 120_000 }, async () => {
  const m = await start("ZZ during", "online");
  await piece(m.rec, 0, "mic");
  await piece(m.rec, 1, "mic");
  await all(m.rec, "tab");
  await x.svc.stopMeeting(owner, m.id);
  const job = x.jobs.finalizeRecording(m.rec);
  let ack: { ok: boolean } | null = null;
  for (let i = 0; i < 2000 && !ack; i++) {
    if ((await recording(m.id)).finalFiles.mic) ack = await piece(m.rec, 2, "mic");
    else await new Promise((r) => setTimeout(r, 2));
  }
  await job;
  assert.equal(ack?.ok, true);
  const r = await recording(m.id);
  assert.equal(r.status, "ready");
  // the three pieces together are the whole tone again: nothing of the late one is missing
  const whole = size(r.finalFiles.tab!.storage_key);
  assert.ok(Math.abs(size(r.finalFiles.mic!.storage_key) - whole) < whole * 0.05, `mic ${size(r.finalFiles.mic!.storage_key)} tab ${whole}`);
  assert.deepEqual(await pieces(m.rec), []);
});

test("M4: starting a silent 'not recorded' meeting again refuses the first recording's late pieces", { skip, timeout: 120_000 }, async () => {
  const m = await start("ZZ restart");
  await x.svc.stopMeeting(null, m.id, "auto_stale", { pending: true });
  const second = (await x.svc.beginScheduledMeeting(owner, m.id, { mode: "in_person", language: "en", consent: true })) as { recordingId: string };
  await assert.rejects(piece(m.rec, 0), /closed/);
  await all(second.recordingId);
  await x.svc.stopMeeting(owner, m.id);
  await runAll();
  assert.equal((await meeting(m.id)).status, "ready");
  // asking again for the closed one does not disturb the finished meeting
  await x.svc.completeRecordingUpload(owner, m.rec);
  assert.equal((await meeting(m.id)).status, "ready");
});

test("M3: failed audio is in the reminder, with its age and size, and is not deleted", { skip, timeout: 120_000 }, async () => {
  const [who] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `fail-${ws.id.slice(0, 6)}@example.com`, name: "Fail", role: "member" }).returning();
  const m = await start("ZZ failed reminder", "in_person", who);
  await all(m.rec, "mic", who);
  await x.svc.stopMeeting(who, m.id);
  delete process.env.PBS_STT_FAKE;
  await runAll();
  process.env.PBS_STT_FAKE = "1";
  assert.equal((await recording(m.id)).status, "failed");
  await x.db.update(x.schema.recordings).set({ deleteAfter: "2020-01-01" }).where(eq(x.schema.recordings.id, m.rec));
  const { queueAudioReminders } = await import("./admin");
  await queueAudioReminders(new Date(Date.now() + 3 * 86_400_000));
  const notes = await x.db.select().from(x.schema.notifications).where(and(eq(x.schema.notifications.workspaceId, ws.id), sql`source_id like ${`audio-due:${m.rec}:%`}`));
  assert.ok(notes.length >= 1, "a reminder");
  assert.match(JSON.stringify(notes), /3 days old/);
  assert.match(JSON.stringify(notes), /[\d.]+ MB/);
  const r = await recording(m.id);
  assert.notEqual(r.deleteStatus, "deleted");
  assert.ok(Object.keys(r.finalFiles).length || (await pieces(m.rec)).length, "the audio is still there");
});

test("stuck processing with no recording at all: failed too, without promising audio or Try again", { skip, timeout: 60_000 }, async () => {
  const m = await start("ZZ kept lost");
  await x.svc.stopMeeting(owner, m.id);
  await x.db.update(x.schema.meetings).set({ status: "processing" }).where(eq(x.schema.meetings.id, m.id));
  await x.db.delete(x.schema.recordings).where(eq(x.schema.recordings.meetingId, m.id));
  await x.jobs.staleMeetingCheck(new Date(Date.now() + 2 * 3600_000), ws.id);
  const after = await meeting(m.id);
  assert.equal(after.status, "failed");
  assert.match(after.failureReason!, /no recording/i);
  assert.doesNotMatch(after.failureReason!, /try again|kept/i);
});
