/*
 * 7.3 "record now, transcribe after Stop" (MEETINGS_LIVE_TRANSCRIPT unset): a meeting with only its safety copy and no
 * live line is transcribed whole by finalize + repair_gaps, the notes wait for that transcript, no "Not recorded" bar
 * shows meanwhile, and the audio is deleted at the end. Throwaway ZZ workspace, fake speech provider, no Claude call.
 * The job handlers are called directly and the queue rows are parked, so a running dev worker never takes them.
 * Needs ffmpeg on PATH. Run: pnpm exec tsx --env-file=.env --test src/server/meetings/afterstop.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
delete process.env.MEETINGS_LIVE_TRANSCRIPT; // the mode under test
for (const k of ["SHERPA_SEGMENTATION_MODEL", "SHERPA_EMBEDDING_MODEL", "SHERPA_VAD_MODEL"]) delete process.env[k];
process.env.PBS_STT_FAKE = "1";
process.env.PBS_STT_POLL_MS = "200";
process.env.ANTHROPIC_API_KEY = "test-key"; // a fake: the summary must stop before any call
process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9/v1/messages";

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("without a live transcript the whole recording is transcribed after Stop", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sum = await import("./summary");
  const jobs = await import("./jobs");
  const core = await import("./core");
  const { workspaces, users, meetings, recordings, recordingGaps, transcripts, transcriptSegments, meetingJobs, meetingSummaries } = schema;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-afterstop-${Date.now()}` }).returning();
  const parked: string[] = [];
  /** A far-future job on the same dedupe key: the real one is never queued, so no worker (this one or the dev server's) runs it. */
  const park = async (kind: "finalize" | "repair_gaps" | "summarize", key: string) => parked.push((await db.insert(meetingJobs).values({ kind, payload: {}, dedupeKey: key, runAt: new Date(Date.now() + 365 * 86_400_000) }).returning({ id: meetingJobs.id }))[0].id);
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${ws.id.slice(0, 6)}@example.com`, name: "Owner", role: "member" }).returning();
    const started = await svc.startMeeting(owner, { language: "en", attendees: [], consent: true, mode: "in_person", title: "ZZ after stop" });
    const id = started.meetingId;
    const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, id));
    await park("finalize", `finalize:${rec.id}`);
    await park("repair_gaps", `repair:${rec.id}`);
    await park("summarize", `summarize:${id}`);

    // Six seconds of safety copy, no live line.
    const file = path.join(tmp, "tone.ogg");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-ac", "1", "-c:a", "libopus", file]);
    const bytes = readFileSync(file);
    const size = Math.ceil(bytes.length / 3);
    for (let i = 0; i < 3; i++) {
      const b = new Uint8Array(bytes.subarray(i * size, (i + 1) * size));
      await svc.uploadRecordingChunk(owner, rec.id, { channel: "mic", seq: i, startMs: i * 2000, durationMs: 2000, mime: "audio/ogg", sha256: sha(b), bytes: b });
    }
    await db.update(recordings).set({ startedAt: new Date(Date.now() - 6000) }).where(eq(recordings.id, rec.id));

    const stop = await svc.stopMeeting(owner, id);
    assert.equal(stop.notRecorded, false, "the safety copy alone counts as recorded");
    const lines = () => db.select().from(transcriptSegments).innerJoin(transcripts, eq(transcripts.id, transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, id));
    assert.equal((await lines()).length, 0);

    // The notes wait for the transcript instead of being written from nothing.
    const [s] = await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, id));
    assert.equal(s?.status, "queued");
    await assert.rejects(sum.runSummary(s.id, 0), (e) => e instanceof sum.RetryLater);

    // Finalize: the joined file, and one gap over the whole channel.
    await jobs.finalizeRecording(rec.id);
    const gaps = await db.select().from(recordingGaps).where(eq(recordingGaps.recordingId, rec.id));
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].channel, "mic");
    assert.equal(gaps[0].startMs, 0);
    assert.ok(gaps[0].endMs >= 5000);
    assert.deepEqual((await svc.getTranscript(owner, id)).gaps, [], "no 'Not recorded' bar while the meeting is being transcribed");
    await assert.rejects(sum.runSummary(s.id, 0), (e) => e instanceof sum.RetryLater);

    // Repair: every line comes from the safety copy; then the transcript is ready and the audio is gone.
    await jobs.repairGaps(rec.id, 0);
    const done = await lines();
    assert.ok(done.length > 0);
    assert.ok(done.every((x) => x.transcript_segments.source === "repair" && x.transcript_segments.channel === "mic"));
    assert.equal((await db.select().from(transcripts).where(eq(transcripts.meetingId, id)))[0].status, "ready");
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, id)))[0].status, "ready");
    assert.deepEqual((await svc.getTranscript(owner, id)).gaps, []);
    const [end] = await db.select().from(recordings).where(eq(recordings.id, rec.id));
    assert.equal(end.deleteStatus, "deleted");
    assert.deepEqual(end.finalFiles, {});
    assert.equal(existsSync(core.recordingDir(ws.id, rec.id)), false, "no audio is kept");
  } finally {
    if (parked.length) await db.delete(meetingJobs).where(inArray(meetingJobs.id, parked)).catch(() => undefined);
    await db.execute(sql`delete from meeting_jobs j where j.status in ('queued', 'failed') and exists (select 1 from meetings m where m.workspace_id = ${ws.id}::uuid and m.id::text = j.payload->>'meetingId')`).catch(() => undefined);
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
