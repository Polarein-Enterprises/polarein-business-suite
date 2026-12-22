/*
 * Speaker-wise transcript for a live mic recording, against Postgres and the real local sherpa models: two voices
 * (macOS `say` Samantha and Daniel, one after the other) go into one mic file whose lines are all "us"; after the
 * finalize tail (repairGaps: separate speakers, match voice profiles, finalize) the lines carry two different
 * speakers, and with the owner's voice profile enrolled the owner's own lines stay "us". Skipped without DATABASE_URL,
 * macOS `say`, ffmpeg or the sherpa models. Run:
 *   pnpm exec tsx --env-file=.env --test src/server/meetings/diarize.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";

const has = (cmd: string, args: string[]) => {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const voices = (names: string[]) => {
  try {
    const all = execFileSync("say", ["-v", "?"]).toString();
    return names.every((n) => all.includes(n));
  } catch {
    return false;
  }
};
// Why it is skipped is printed by node:test ("# SKIP ..."). It needs macOS `say` (the two test voices), so it never runs on Linux CI or the cloud sandbox, only on a Mac with the sherpa models set up (scripts/setup-transcription.sh).
const missing = [
  !process.env.DATABASE_URL && "DATABASE_URL",
  !process.env.SHERPA_SEGMENTATION_MODEL && "SHERPA_SEGMENTATION_MODEL",
  !process.env.SHERPA_EMBEDDING_MODEL && "SHERPA_EMBEDDING_MODEL",
  !voices(["Daniel", "Samantha"]) && "macOS `say` voices Daniel and Samantha",
  !has("ffmpeg", ["-version"]) && "ffmpeg",
].filter(Boolean);
const skip = missing.length ? `needs ${missing.join(", ")}` : false;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
process.env.MEETINGS_LIVE_TRANSCRIPT = "1"; // these checks are about the live transcript path

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (await import("../../../server/stt/sherpa")).stopSherpa();
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const LINES: [string, string][] = [
  ["Samantha", "Good morning everyone. Thanks for joining the call today. Let us start with the budget review for the quarter."],
  ["Daniel", "Thanks for having me. I have gone through the numbers and the marketing spend is a little above plan, but revenue is on track."],
  ["Samantha", "That sounds fine. Can you send the updated forecast to the team by Friday afternoon?"],
  ["Daniel", "Yes, I will send it on Friday. I will also add the hiring plan for the second half of the year."],
];

test("a mic recording of two people is separated into two speakers at finalize", { skip, timeout: 240_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const jobs = await import("./jobs");
  const core = await import("./core");
  const { speakerName } = await import("../../lib/meetings/transcript");
  const { embedFile } = await import("../../../server/stt/sherpa");
  const { meanEmbedding } = await import("../../../server/stt/cluster");
  const { seal } = await import("../secret-box");
  const { workspaces, users, meetings, recordings, transcripts, transcriptSegments, voiceProfiles } = schema;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-diar-${Date.now()}` }).returning();
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${ws.id.slice(0, 6)}@example.com`, name: "Owner", role: "member" }).returning();
    const [kasif] = await db.insert(users).values({ workspaceId: ws.id, email: `kasif-${ws.id.slice(0, 6)}@example.com`, name: "Kasif", role: "member" }).returning();

    // The two-voice clip: each line spoken, then joined in order (16 kHz mono).
    const work = path.join(tmp, "clip");
    mkdirSync(work);
    const parts = LINES.map(([voice, text], i) => {
      const f = path.join(work, `p${i}.wav`);
      execFileSync("say", ["-v", voice, "--file-format=WAVE", "--data-format=LEI16@16000", "-o", f, text]);
      return f;
    });
    const durations = parts.map((f) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString()) * 1000);
    const joined = path.join(work, "mic.wav");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...parts.flatMap((f) => ["-i", f]), "-filter_complex", `concat=n=${parts.length}:v=0:a=1`, "-ac", "1", "-ar", "16000", joined]);

    const started = await svc.startMeeting(owner, { language: "en", attendees: [{ userId: kasif.id }], consent: true, mode: "online", title: "ZZ two voices", platform: "other", customUrl: "https://meet.example.com/zz-two" });
    const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, started.meetingId));
    mkdirSync(core.recordingDir(ws.id, rec.id), { recursive: true }); // where the real finalize leaves the joined files
    const stored = path.join(core.recordingDir(ws.id, rec.id), "mic.wav");
    copyFileSync(joined, stored);
    const total = Math.round(durations.reduce((a, b) => a + b, 0));
    await db.update(recordings).set({ status: "ready", durationMs: total, finalFiles: { mic: { storage_key: core.storageKey(stored), mime: "audio/wav", size_bytes: 1 } } }).where(eq(recordings.id, rec.id));
    await db.update(meetings).set({ status: "processing", recordedMs: total }).where(eq(meetings.id, started.meetingId));
    let at = 0;
    const segs = LINES.map(([, text], i) => {
      const s = { startMs: Math.round(at), endMs: Math.round(at + durations[i]), text };
      at += durations[i];
      return s;
    });
    await svc.appendTranscriptSegments(started.meetingId, rec.id, "mic", segs, "live", { mode: "online" });
    const labels = async () => (await db.select({ l: transcriptSegments.speakerLabel, t: transcriptSegments.startMs }).from(transcriptSegments).innerJoin(transcripts, eq(transcripts.id, transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, started.meetingId)).orderBy(transcriptSegments.startMs)).map((x) => x.l);
    assert.deepEqual(await labels(), ["us", "us", "us", "us"], "live lines are all us");

    // Speakers separated at the mic, no voice profiles yet -> Speaker 1 / Speaker 2.
    await jobs.relabelSpeakers(started.meetingId);
    const first = await labels();
    assert.equal(first[0], first[2]);
    assert.equal(first[1], first[3]);
    assert.notEqual(first[0], first[1]);
    assert.deepEqual(first, ["mic_1", "mic_2", "mic_1", "mic_2"]);
    assert.deepEqual(first.slice(0, 2).map((l) => speakerName(l, new Map(), "online", "Owner")), ["Speaker 1", "Speaker 2"]);

    // Renaming a speaker to a person is one assignment: it names every line of that voice.
    await svc.assignSpeakerByName(owner, started.meetingId, "mic_2", "Daniel Guest");
    const att = await db.query.meetingAttendees.findMany({ where: (a, { eq: e }) => e(a.meetingId, started.meetingId) });
    assert.equal(att.find((a) => a.speakerLabel === "mic_2")?.displayName, "Daniel Guest");

    // The owner enrols a voice profile (Samantha's lines): their own voice goes back to "us", the other stays separate.
    const [samantha] = [await embedFile(parts[0])];
    await db.insert(voiceProfiles).values({ workspaceId: ws.id, userId: owner.id, embedding: seal(JSON.stringify(meanEmbedding(samantha))), modelVersion: "3dspeaker-eres2net-base", status: "ready", consentedAt: new Date(), consentText: "test" });
    await jobs.relabelSpeakers(started.meetingId);
    assert.deepEqual(await labels(), ["us", "mic_1", "us", "mic_1"]);

    // The finalize tail keeps those labels and then deletes the audio: no file, no chunks, marked removed, transcript kept.
    assert.ok(existsSync(stored));
    await jobs.repairGaps(rec.id, 0);
    assert.deepEqual(await labels(), ["us", "mic_1", "us", "mic_1"]);
    assert.equal(existsSync(stored) || existsSync(core.recordingDir(ws.id, rec.id)), false, "the recording folder is gone");
    const [after] = await db.select().from(recordings).where(eq(recordings.id, rec.id));
    assert.equal(after.deleteStatus, "deleted");
    assert.deepEqual(after.finalFiles, {});
    assert.ok(after.audioDeletedAt);
    assert.equal((await db.select().from(transcripts).where(eq(transcripts.meetingId, started.meetingId)))[0].status, "ready");
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'recordingId' in (select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${ws.id}) or payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from voice_profiles where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
