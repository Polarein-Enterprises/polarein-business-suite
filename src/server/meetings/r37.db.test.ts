/*
 * 7.3, review R37: a live recording with no speech found keeps its audio; a second microphone session keeps its time;
 * a repeated upload job leaves a finished meeting alone; two lines in one millisecond are both stored; a task from a
 * meeting you can't open carries no quote. Throwaway ZZ workspace, a speech engine stand-in on the loopback address.
 * Needs ffmpeg. Run: pnpm exec tsx --env-file=.env --test src/server/meetings/r37.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { and, asc, eq, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(tmpdir(), "pbs-r37-"));
process.env.MEETINGS_DATA_DIR = tmp;
delete process.env.MEETINGS_LIVE_TRANSCRIPT;
for (const k of ["SHERPA_SEGMENTATION_MODEL", "SHERPA_EMBEDDING_MODEL", "SHERPA_VAD_MODEL", "ANTHROPIC_API_KEY", "PBS_STT_FAKE"]) delete process.env[k];
process.env.PBS_STT_POLL_MS = "200";

process.env.COLLAB_SECRET ??= "y".repeat(40);
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const only = req.resolve("server-only");
req.cache[only] = { id: only, filename: only, loaded: true, exports: {} } as never;

let heard: string[] = ["We ship on Monday."];
const engine = createServer((rq, res) => {
  rq.resume();
  rq.on("end", () => {
    if (rq.method !== "POST") return void res.writeHead(200).end("ok");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ language: "en", segments: heard.map((text, i) => ({ start: i * 2, end: i * 2 + 2, text, avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.2 })) }));
  });
});

// The collab server in miniature: keeps each page body in page_docs, so it can be read back.
let collab: { destroy(): Promise<void> } | null = null;
async function startCollab() {
  const { Server } = await import("@hocuspocus/server");
  const Y = await import("yjs");
  const { db } = await import("../db");
  const port = 19_000 + Math.floor(Math.random() * 1000);
  const server = new Server({
    port,
    address: "127.0.0.1",
    quiet: true,
    debounce: 50,
    async onStoreDocument({ documentName, document }) {
      await db.execute(sql`insert into page_docs (page_id, state, updated_at) values (${documentName}, ${Buffer.from(Y.encodeStateAsUpdate(document))}, now()) on conflict (page_id) do update set state = excluded.state`);
    },
  });
  await server.listen();
  collab = server;
  process.env.NEXT_PUBLIC_COLLAB_URL = `ws://127.0.0.1:${port}`;
}

async function load() {
  const { db, schema } = await import("../db");
  return { db, schema, svc: await import("./service"), jobs: await import("./jobs"), tasks: await import("./tasks"), worker: await import("../../../server/meetings-worker") };
}
let x: Awaited<ReturnType<typeof load>>;
let ws: { id: string };
type User = Parameters<Awaited<ReturnType<typeof load>>["svc"]["startMeeting"]>[0];
let owner: User;
let tone: Buffer;

const person = async (name: string, role: "member" | "admin" = "member") => (await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `${name}-${ws.id.slice(0, 6)}@example.com`, name: `ZZ ${name}`, role }).returning())[0] as User;

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => engine.listen(0, "127.0.0.1", r));
  Object.assign(process.env, { WHISPER_ENGINE: "faster-whisper", WHISPER_SERVER_URL: `http://127.0.0.1:${(engine.address() as AddressInfo).port}` });
  x = await load();
  await startCollab();
  [ws] = await x.db.insert(x.schema.workspaces).values({ name: `ZZ zz-r37-${Date.now()}` }).returning();
  process.env.MEETINGS_JOBS_WORKSPACE = ws.id;
  owner = await person("owner");
  const file = path.join(tmp, "tone.ogg");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ac", "1", "-c:a", "libopus", file]);
  tone = readFileSync(file);
});

after(async () => {
  await collab?.destroy();
  if (x) {
    await x.db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(x.db, [ws.id]);
    await x.db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await x.db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await x.db.delete(x.schema.users).where(eq(x.schema.users.workspaceId, ws.id)).catch(() => undefined);
    await x.db.delete(x.schema.workspaces).where(eq(x.schema.workspaces.id, ws.id)).catch(() => undefined);
  }
  engine.close();
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const meeting = async (id: string) => (await x.db.select().from(x.schema.meetings).where(eq(x.schema.meetings.id, id)))[0]!;
const recording = async (id: string) => (await x.db.select().from(x.schema.recordings).where(eq(x.schema.recordings.meetingId, id)))[0]!;
const lines = async (id: string) =>
  (await x.db.select({ s: x.schema.transcriptSegments }).from(x.schema.transcriptSegments).innerJoin(x.schema.transcripts, eq(x.schema.transcripts.id, x.schema.transcriptSegments.transcriptId)).where(eq(x.schema.transcripts.meetingId, id)).orderBy(asc(x.schema.transcriptSegments.startMs))).map((r) => r.s);
const start = async (title: string) => {
  owner = await person(title.replace(/\W/g, ""));
  const r = await x.svc.startMeeting(owner, { title, mode: "in_person", language: "en", attendees: [], consent: true });
  return { id: r.meetingId, rec: r.recordingId! };
};
/** A whole recording in one piece, as one microphone session sends it. */
const session = (rec: string, seq: number, startMs: number) => {
  const b = new Uint8Array(tone);
  return x.svc.uploadRecordingChunk(owner, rec, { channel: "mic", seq, startMs, durationMs: 2000, mime: "audio/ogg", sha256: createHash("sha256").update(b).digest("hex"), bytes: b });
};
const drainAll = async () => {
  for (let i = 0; i < 5; i++) {
    await x.db.execute(sql`update meeting_jobs set run_at = now() where status = 'queued'`);
    await x.worker.drain();
  }
};

test("R37-2: no speech found in a live recording: the audio is kept and Try again is offered", { skip, timeout: 120_000 }, async () => {
  heard = [];
  const m = await start("ZZ r37 silent");
  await session(m.rec, 0, 0);
  await x.svc.stopMeeting(owner, m.id);
  await drainAll();
  assert.equal((await meeting(m.id)).status, "failed");
  assert.match((await meeting(m.id)).failureReason!, /No speech was found/);
  const rec = await recording(m.id);
  assert.equal(rec.status, "failed");
  assert.equal(rec.deleteStatus, "kept");
  assert.ok(existsSync(path.join(tmp, "ws", ws.id, m.rec)), "the audio is kept");
  heard = ["We ship on Monday."];
  await x.svc.completeRecordingUpload(owner, m.rec); // Try again
  await drainAll();
  assert.equal((await meeting(m.id)).status, "ready");
  assert.equal((await lines(m.id)).length, 1);
  assert.equal((await recording(m.id)).deleteStatus, "deleted");
});

test("R37-1: a second microphone session is put at its own time, with silence before it", { skip, timeout: 120_000 }, async () => {
  const m = await start("ZZ r37 reload");
  await session(m.rec, 0, 0);
  await session(m.rec, 1, 20_000); // the page was reloaded: a new stream with its own header
  await x.svc.stopMeeting(owner, m.id);
  await x.jobs.finalizeRecording(m.rec);
  const file = path.join(tmp, "ws", ws.id, m.rec, "mic.ogg");
  const pcm = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 8 * 1024 * 1024 });
  const loud = (fromS: number, toS: number) => {
    let max = 0;
    for (let i = fromS * 16000; i < Math.min(toS * 16000, pcm.length - 1); i += 2) max = Math.max(max, Math.abs(pcm.readInt16LE(i)));
    return max > 1000;
  };
  assert.ok(Math.abs(pcm.length / 16000 - 22) < 0.5, `22 s of audio, got ${pcm.length / 16000}`);
  assert.deepEqual([loud(0, 2), loud(3, 19), loud(20, 22)], [true, false, true]);
});

test("R37-4: the upload job run again after success leaves the meeting alone", { skip, timeout: 120_000 }, async () => {
  const b = new Uint8Array(tone);
  const u = await x.svc.startRecordingUpload(owner, { title: "ZZ r37 upload", sourceName: "a.ogg", sizeBytes: b.length, language: "en", attendees: [], consent: true, heldAt: new Date().toISOString(), kind: "upload" });
  await x.svc.uploadRecordingChunk(owner, u.recordingId!, { channel: "upload", seq: 0, startMs: 0, durationMs: 0, mime: "audio/ogg", sha256: createHash("sha256").update(b).digest("hex"), bytes: b });
  await x.svc.completeRecordingUpload(owner, u.recordingId!);
  await drainAll();
  assert.equal((await meeting(u.meetingId)).status, "ready");
  await x.jobs.transcribeUploadedRecording(u.recordingId!, 0);
  assert.equal((await meeting(u.meetingId)).status, "ready");
  assert.equal((await meeting(u.meetingId)).failureReason, null);
});

test("R37-5: two lines starting in the same millisecond are both stored", { skip, timeout: 60_000 }, async () => {
  const m = await start("ZZ r37 same start");
  const two = [{ startMs: 1000, endMs: 2000, text: "Yes." }, { startMs: 1000, endMs: 2500, text: "No." }];
  await x.svc.appendTranscriptSegments(m.id, m.rec, "mic", two, "repair", { mode: "in_person" });
  await x.svc.appendTranscriptSegments(m.id, m.rec, "mic", two, "repair", { mode: "in_person" }); // sent again: nothing new
  assert.deepEqual((await lines(m.id)).map((l) => [l.startMs, l.text]), [[1000, "Yes."], [1001, "No."]]);
  await x.svc.stopMeeting(owner, m.id);
});

test("R37-6: a task accepted by someone who can't open the meeting carries no quote", { skip, timeout: 60_000 }, async () => {
  const lead = await person("lead", "admin");
  const [t] = await x.db.insert(x.schema.teamspaces).values({ workspaceId: ws.id, name: "ZZ r37 team", createdBy: lead.id }).returning();
  await x.db.insert(x.schema.teamspaceMembers).values({ teamspaceId: t!.id, userId: lead.id, role: "owner", sidebarPosition: "a0" });
  await x.tasks.createTasksTable(lead, t!.id);
  const m = await start("ZZ r37 private");
  const [line] = await x.svc.appendTranscriptSegments(m.id, m.rec, "mic", [{ startMs: 0, endMs: 1000, text: "The private words." }], "repair", { mode: "in_person" });
  const [item] = await x.db.insert(x.schema.meetingActionItems).values({ meetingId: m.id, source: "person", text: "ZZ do it", position: "a0", status: "suggested", teamspaceId: t!.id, suggestedTo: lead.id, sourceSegmentIds: [line!.id] }).returning();
  const { rowId } = await x.tasks.acceptSuggestion(lead, item!.id);
  const page = async () => (await x.db.execute<{ state: Buffer }>(sql`select state from page_docs where page_id = ${rowId!}`))[0]?.state.toString("utf8") ?? "";
  for (let i = 0; i < 50 && !(await page()).includes("From meeting"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok((await page()).includes("From meeting"), "the task's page is written");
  assert.ok(!(await page()).includes("The private words."));
  await x.svc.stopMeeting(owner, m.id);
});

test("R38-1: a piece of a few bytes never loses the recording, at the start of a stream, at its end, or all along", { skip, timeout: 120_000 }, async () => {
  const file = path.join(tmp, "tone.webm");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-ac", "1", "-c:a", "libopus", file]);
  const w = readFileSync(file);
  const cut = (at: number) => [w.subarray(0, at), w.subarray(at)];
  const tiny = Array.from({ length: Math.ceil(w.length / 7) }, (_, i) => w.subarray(i * 7, i * 7 + 7));
  /** Each entry is one microphone session: when it started, and the pieces it sent. */
  const joined = async (name: string, sessions: [number, Buffer[]][]) => {
    const m = await start(`ZZ r38 ${name}`);
    let seq = 0;
    for (const [startMs, parts] of sessions)
      for (const [i, part] of parts.entries()) {
        const b = new Uint8Array(part);
        await x.svc.uploadRecordingChunk(owner, m.rec, { channel: "mic", seq: seq++, startMs: startMs + i, durationMs: i ? 0 : 2000, mime: "audio/webm", sha256: createHash("sha256").update(b).digest("hex"), bytes: b });
      }
    await x.svc.stopMeeting(owner, m.id);
    await x.jobs.finalizeRecording(m.rec);
    const out = path.join(tmp, "ws", ws.id, m.rec, "mic.webm");
    return execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", out, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 8 * 1024 * 1024 }).length / 16000;
  };
  const about = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < 0.5, `${what}: ${want} s expected, got ${got}`);
  about(await joined("one byte first", [[0, cut(1)]]), 2, "one byte first");
  about(await joined("short first after reload", [[0, [w]], [20_000, cut(1)]]), 22, "short first piece after a reload");
  about(await joined("three bytes after reload", [[0, [w]], [20_000, cut(3)]]), 22, "three bytes first after a reload");
  about(await joined("short last", [[0, cut(w.length - 3)]]), 2, "short last piece");
  about(await joined("short last then reload", [[0, cut(w.length - 3)], [20_000, [w]]]), 22, "short last piece before a reload");
  about(await joined("only short", [[0, tiny]]), 2, "only short pieces");
  // Nothing readable at all: no error, the bytes are kept for a person to look at.
  const m = await start("ZZ r38 one byte only");
  await x.svc.uploadRecordingChunk(owner, m.rec, { channel: "mic", seq: 0, startMs: 0, durationMs: 100, mime: "audio/webm", sha256: createHash("sha256").update(w.subarray(0, 1)).digest("hex"), bytes: new Uint8Array(w.subarray(0, 1)) });
  await x.svc.stopMeeting(owner, m.id);
  await x.jobs.finalizeRecording(m.rec);
  assert.ok(existsSync(path.join(tmp, "ws", ws.id, m.rec, "mic.webm")));
  // A stream that can't be read at all doesn't take the others with it.
  about(await joined("garbage session", [[0, [w]], [20_000, [Buffer.concat([w.subarray(0, 4), Buffer.alloc(64)])]]]), 2, "unreadable second stream");
});

/** Makes one write fail in the database, as if the process had stopped just before it. */
async function failing(table: string, when: string, run: () => Promise<unknown>) {
  await x.db.execute(sql`create or replace function zz_r37_stop() returns trigger language plpgsql as 'begin raise exception ''zz stopped here''; end'`);
  await x.db.execute(sql.raw(`create trigger zz_r37_stop before update on ${table} for each row when (${when}) execute function zz_r37_stop()`));
  try {
    await run();
  } finally {
    await x.db.execute(sql.raw(`drop trigger zz_r37_stop on ${table}; drop function zz_r37_stop()`));
  }
}
const upload = async (title: string) => {
  owner = await person(title.replace(/\W/g, ""));
  const b = new Uint8Array(tone);
  const u = await x.svc.startRecordingUpload(owner, { title, sourceName: "a.ogg", sizeBytes: b.length, language: "en", attendees: [], consent: true, heldAt: new Date().toISOString(), kind: "upload" });
  await x.svc.uploadRecordingChunk(owner, u.recordingId!, { channel: "upload", seq: 0, startMs: 0, durationMs: 0, mime: "audio/ogg", sha256: createHash("sha256").update(b).digest("hex"), bytes: b });
  await x.svc.completeRecordingUpload(owner, u.recordingId!);
  return { id: u.meetingId, rec: u.recordingId! };
};
const jobsFor = async (rec: string, kind: string) => [...(await x.db.execute<{ status: string; attempts: number }>(sql`select status, attempts from meeting_jobs where kind = ${kind} and payload->>'recordingId' = ${rec}`))];

test("R37-7 and R37-9: stopped after the audio was removed: the meeting stays ready, its notes are asked for, removal is tried again", { skip, timeout: 120_000 }, async () => {
  heard = ["We ship on Monday."];
  const u = await upload("ZZ r37 stopped");
  await failing("recordings", `new.id = '${u.rec}' and new.delete_status = 'deleted'`, drainAll);
  assert.equal((await jobsFor(u.rec, "remove_audio")).length, 1, "the removal is queued again");
  assert.ok(!existsSync(path.join(tmp, "ws", ws.id, u.rec)), "the files were already gone");
  await x.db.delete(x.schema.meetingSummaries).where(eq(x.schema.meetingSummaries.meetingId, u.id)); // stopped before the notes were asked for
  process.env.ANTHROPIC_API_KEY = "test-key";
  try {
    await x.jobs.transcribeUploadedRecording(u.rec, 0);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
  assert.equal((await meeting(u.id)).status, "ready");
  assert.equal((await meeting(u.id)).failureReason, null);
  assert.equal((await recording(u.id)).deleteStatus, "deleted");
  assert.ok((await x.db.select().from(x.schema.meetingSummaries).where(eq(x.schema.meetingSummaries.meetingId, u.id))).length, "the notes are asked for");
});

test("R37-7: a failure is told in a plain sentence, without server paths", { skip, timeout: 120_000 }, async () => {
  const u = await upload("ZZ r37 plain");
  await x.db.update(x.schema.recordings).set({ finalFiles: { upload: { storage_key: "ws/zz-missing/a.ogg", mime: "audio/ogg", size_bytes: 1 } } }).where(eq(x.schema.recordings.id, u.rec));
  await drainAll();
  const why = (await meeting(u.id)).failureReason!;
  assert.ok(why && !why.includes(tmp) && !why.includes("ffmpeg") && !why.includes("/"), why);
});

test("R37-8: working copies left by a killed run are cleared, ours only", { skip }, async () => {
  const { workDir, clearWorkDir } = await import("../../../server/stt/whisper");
  const left = path.join(workDir(), "pbs-whisper-in-zz");
  mkdirSync(left, { recursive: true });
  writeFileSync(path.join(left, "in.wav"), "x");
  const other = mkdtempSync(path.join(tmpdir(), "zz-not-ours-"));
  await clearWorkDir();
  assert.ok(!existsSync(left));
  assert.ok(existsSync(other));
  rmSync(other, { recursive: true });
});

test("R37-10: a job that was running when the process died counts that try, and gives up after the third", { skip, timeout: 60_000 }, async () => {
  const m = await start("ZZ r37 killer");
  await session(m.rec, 0, 0);
  await x.svc.stopMeeting(owner, m.id);
  const state = () => jobsFor(m.rec, "finalize").then((r) => r[0]!);
  const running = () => x.db.execute(sql`update meeting_jobs set status = 'running', locked_at = now() where payload->>'recordingId' = ${m.rec}`);
  await running();
  await x.worker.requeueInterrupted();
  assert.deepEqual(await state(), { status: "queued", attempts: 1 });
  await running();
  await x.worker.requeueInterrupted();
  await running();
  await x.worker.requeueInterrupted();
  assert.deepEqual(await state(), { status: "failed", attempts: 3 });
  assert.equal((await meeting(m.id)).status, "failed", "the meeting says so and offers Try again");
  assert.ok(existsSync(path.join(tmp, "ws", ws.id, m.rec)), "the audio is kept");
});

test("several workers: a job whose worker went silent is taken over, one that is still reported is not", { skip, timeout: 60_000 }, async () => {
  const m = await start("ZZ r37 two workers");
  await session(m.rec, 0, 0);
  await x.svc.stopMeeting(owner, m.id);
  const state = () => jobsFor(m.rec, "finalize").then((r) => r[0]!);
  const running = (ago: string) => x.db.execute(sql`update meeting_jobs set status = 'running', locked_at = now() - interval '4 hours', updated_at = now() - ${ago}::interval, run_at = now() + interval '1 day' where payload->>'recordingId' = ${m.rec}`);
  await running("1 minute");
  await x.worker.drain(0);
  assert.deepEqual(await state(), { status: "running", attempts: 0 }, "four hours of work by a worker that still speaks");
  await running("4 minutes");
  await x.worker.drain(0);
  assert.deepEqual(await state(), { status: "queued", attempts: 1 });
});

test("R37-11: a gap's lines are saved only together with its mark", { skip, timeout: 120_000 }, async () => {
  heard = ["Only once."];
  const m = await start("ZZ r37 twice");
  await session(m.rec, 0, 0);
  await x.svc.stopMeeting(owner, m.id);
  await x.jobs.finalizeRecording(m.rec);
  await failing("recording_gaps", `new.recording_id = '${m.rec}' and new.status = 'repaired'`, () => x.jobs.repairGaps(m.rec, 2));
  assert.equal((await lines(m.id)).length, 0);
});
