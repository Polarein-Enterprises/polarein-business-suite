/*
 * 7.9 the transcriber from end to end: stop -> transcribe -> filter -> speakers -> audio deleted -> clean-up -> notes,
 * and a failure at each step. The speech engine, the voice separator and Claude are fakes on this machine. Needs ffmpeg.
 * Run: pnpm exec tsx --env-file=.env --test src/server/meetings/pipeline.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { and, asc, eq, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(tmpdir(), "pbs-pipeline-"));
process.env.MEETINGS_DATA_DIR = tmp;
for (const k of ["MEETINGS_LIVE_TRANSCRIPT", "PBS_STT_FAKE", "GROQ_API_KEY", "SHERPA_VAD_MODEL", "ANTHROPIC_API_KEY"]) delete process.env[k];
process.env.PBS_STT_POLL_MS = "100";

// What each part does in the running test: flipped to make one step fail.
const down = { engine: false, voices: false, cleanup: false, notes: false };
let invent = false; // the notes answer carries an owner and dates nobody said
let hold: Promise<void> | null = null; // the engine answers only once this resolves
const atOnce = { now: 0, most: 0 }; // clean-up requests
const asked = { engine: [] as string[], cleanup: 0, notes: [] as string[] };

const line = (start: number, end: number, text: string, more: object = {}) => ({ start, end, text, avg_logprob: -0.1, no_speech_prob: 0.01, compression_ratio: 1.2, ...more });
const engine = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    if (req.method !== "POST") return void res.writeHead(200).end("ok");
    if (down.engine) return void res.writeHead(400).end("no");
    asked.engine.push(Buffer.concat(chunks).toString("latin1"));
    const answer = () => res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        language: "en",
        segments: [
          line(0, 20, " um so we will send the file to kasif on Friday"),
          line(20, 40, " we will not pay 40000 rupees"),
          line(40, 42, " Thank you.", { avg_logprob: -1.6, no_speech_prob: 0.8 }),
        ],
      }),
    );
    void (hold ?? Promise.resolve()).then(answer);
  });
});

const ai = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const j = JSON.parse(body);
    const tool = j.tools[0].name as string;
    const user = String(j.messages[0].content);
    const cleaning = tool === "submit_clean_lines";
    if (cleaning) asked.cleanup++;
    else asked.notes.push(JSON.stringify(j.system) + user);
    if (cleaning ? down.cleanup : down.notes) return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "no" } }));
    let input: object;
    if (cleaning) {
      // Tidies the first line; changes a figure and drops a "not" in the second (the guards must refuse it).
      input = { lines: [...user.matchAll(/^\[(L\d+)\] [^:]*: (.*)$/gm)].map((m) => ({ ref: m[1], text: m[2].startsWith("um so") ? "So we will send the file to Kasif on Friday." : "We will pay 4000 rupees." })) };
    } else {
      const refs = [...String(j.system.at(-1).text).matchAll(/\[(t\d+)\]/g)].map((m) => m[1]);
      input = { title: "ZZ notes", headlines: [{ heading: "File", bullets: [{ text: "File goes on Friday", segment_ids: refs.slice(0, 1) }] }], decisions: [{ text: "Do not pay", segment_ids: refs.slice(1, 2) }, { text: "Invented", segment_ids: [] }], action_items: [], discussion: [] };
      if (invent)
        Object.assign(input, {
          action_items: [
            { text: "Send the file", owner_name: "Zubeida", due_text: "Friday", due_date: "2020-01-01", segment_ids: refs.slice(0, 1) },
            { text: "Refuse the payment", owner_name: "Kasif", due_text: null, due_date: "2031-03-03", segment_ids: refs.slice(1, 2) },
          ],
        });
    }
    const answer = () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ content: [{ type: "tool_use", name: tool, input }], usage: { input_tokens: 10, output_tokens: 5 } }));
    if (!cleaning) return void answer();
    atOnce.most = Math.max(atOnce.most, ++atOnce.now);
    setTimeout(() => (atOnce.now--, answer()), 50);
  });
});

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
  await Promise.all([engine, ai].map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r))));
  const at = (s: typeof ai) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const voices = path.join(tmp, "voices.cjs");
  writeFileSync(voices, `require("fs").appendFileSync(${JSON.stringify(path.join(tmp, "voices-runs"))}, "x");
if (require("fs").existsSync(${JSON.stringify(path.join(tmp, "voices-down"))})) process.exit(1); const turns = [{start:0,end:20,speaker:0},{start:20,end:42,speaker:1}];
console.log(JSON.stringify(process.argv[7] === "voices" ? { turns, voices: [{speaker:0,seconds:20,vec:[1,0]},{speaker:1,seconds:22,vec:[0,1]}] } : turns));`);
  Object.assign(process.env, { WHISPER_ENGINE: "faster-whisper", WHISPER_SERVER_URL: at(engine), PBS_DIARIZE_CLI: voices, SHERPA_SEGMENTATION_MODEL: voices, SHERPA_EMBEDDING_MODEL: voices, ANTHROPIC_API_KEY: "test-key", ANTHROPIC_BASE_URL: `${at(ai)}/v1/messages` });
  x = await load();
  [ws] = await x.db.insert(x.schema.workspaces).values({ name: `ZZ zz-pipeline-${Date.now()}` }).returning();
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
  engine.close();
  ai.close();
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const piece = (rec: string, seq: number, channel = "mic", who = owner) => {
  const size = Math.ceil(bytes.length / 3);
  const b = new Uint8Array(bytes.subarray(seq * size, (seq + 1) * size));
  return x.svc.uploadRecordingChunk(who, rec, { channel, seq, startMs: seq * 2000, durationMs: 2000, mime: "audio/ogg", sha256: sha(b), bytes: b });
};
const all = async (rec: string, channel = "mic", who = owner) => {
  for (let i = 0; i < 3; i++) await piece(rec, i, channel, who);
};
// "in_person": one room microphone, whose whole file is separated into voices.
const run = async (title: string) => {
  const [who] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `${title.replace(/\W/g, "")}-${ws.id.slice(0, 6)}@example.com`, name: "ZZ Kasif", role: "member" }).returning();
  const m = await x.svc.startMeeting(who, { title, mode: "in_person", language: "en", attendees: [], consent: true });
  const id = { id: m.meetingId, rec: m.recordingId!, who };
  await all(id.rec, "mic", who);
  await x.svc.stopMeeting(who, id.id);
  await drainAll();
  return id;
};
const drainAll = async () => {
  for (let i = 0; i < 5; i++) {
    await x.db.execute(sql`update meeting_jobs set run_at = now() where status = 'queued'`);
    await x.worker.drain();
  }
};
const lines = async (meetingId: string) =>
  x.db
    .select({ s: x.schema.transcriptSegments })
    .from(x.schema.transcriptSegments)
    .innerJoin(x.schema.transcripts, eq(x.schema.transcripts.id, x.schema.transcriptSegments.transcriptId))
    .where(and(eq(x.schema.transcripts.meetingId, meetingId), eq(x.schema.transcriptSegments.isSuppressed, false)))
    .orderBy(asc(x.schema.transcriptSegments.startMs))
    .then((r) => r.map((v) => v.s));
const audio = (rec: string) => existsSync(path.join(tmp, "ws", ws.id, rec));
const meeting = async (id: string) => (await x.db.select().from(x.schema.meetings).where(eq(x.schema.meetings.id, id)))[0];
const notes = async (id: string) => (await x.db.select().from(x.schema.meetingSummaries).where(eq(x.schema.meetingSummaries.meetingId, id)));

test("stop, transcribe, filter, speakers, clean, notes, audio deleted", { skip, timeout: 120_000 }, async () => {
  const m = await run("ZZ pipeline whole");
  assert.equal((await meeting(m.id)).status, "ready");
  const l = await lines(m.id);
  assert.deepEqual(l.map((s) => s.text), ["So we will send the file to Kasif on Friday.", "we will not pay 40000 rupees"], "invented line gone, tidy line cleaned, changed figure refused");
  assert.equal(l[0].originalText, "um so we will send the file to kasif on Friday");
  assert.equal(l[1].originalText, null);
  assert.equal(new Set(l.map((s) => s.speakerLabel)).size, 2, "two voices");
  assert.equal(readFileSync(path.join(tmp, "voices-runs"), "utf8"), "x", "the recording is separated into voices once, not twice");
  assert.equal(audio(m.rec), false, "audio deleted");
  assert.equal((await meeting(m.id)).summaryStatus, "ready");
  assert.ok(asked.notes.some((n) => n.includes("send the file to Kasif")));
  const [s] = await notes(m.id);
  assert.deepEqual(s.decisions.map((d) => d.text), ["Do not pay", "Invented (unverified)"]);
  assert.match(asked.engine[0], /name="hotwords"[\s\S]*ZZ Kasif/);
});

test("a meeting that still runs is transcribed in the background: nothing shows, and only the end is left after Stop", { skip, timeout: 120_000 }, async () => {
  process.env.PBS_AHEAD_MS = "10000";
  const file = path.join(tmp, "long.ogg");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "aevalsrc=0.4*sin(2000*t)*mod(floor(t)*7\\,10)/10:d=26:s=16000", "-ac", "1", "-c:a", "libopus", file]);
  const whole = readFileSync(file);
  const size = Math.ceil(whole.length / 13);
  const m = await x.svc.startMeeting(owner, { title: "ZZ pipeline ahead", mode: "in_person", language: "en", attendees: [], consent: true });
  const send = async (from: number, to: number) => {
    for (let seq = from; seq < to; seq++) {
      const b = new Uint8Array(whole.subarray(seq * size, (seq + 1) * size));
      await x.svc.uploadRecordingChunk(owner, m.recordingId!, { channel: "mic", seq, startMs: seq * 2000, durationMs: 2000, mime: "audio/ogg", sha256: sha(b), bytes: b });
    }
  };
  const sent = () => asked.engine.reduce((n, b) => n + b.length, 0) / 32_000; // seconds of sound the engine was given
  try {
    await send(0, 9);
    await x.jobs.queueAhead(ws.id);
    assert.equal((await x.db.execute(sql`select 1 from meeting_jobs where kind = 'transcribe_ahead' and payload->>'recordingId' = ${m.recordingId}`)).length, 0, "too early");
    await x.db.update(x.schema.recordings).set({ startedAt: new Date(Date.now() - 26_000) }).where(eq(x.schema.recordings.id, m.recordingId!));
    await x.jobs.queueAhead(ws.id);
    await x.worker.drain();
    const kept = path.join(tmp, "ws", ws.id, m.recordingId!, "ahead-mic.json");
    assert.ok(JSON.parse(readFileSync(kept, "utf8")).pieces.length >= 1);
    assert.equal((await lines(m.meetingId)).length, 0, "no live transcript");
    assert.equal((await meeting(m.meetingId)).status, "recording");
    await send(9, 13);
    const before = sent();
    await x.svc.stopMeeting(owner, m.meetingId);
    await drainAll();
    assert.ok(sent() - before < 22, `only the end is sent after Stop: ${sent() - before} s`);
    assert.equal((await meeting(m.meetingId)).status, "ready");
    assert.equal((await meeting(m.meetingId)).summaryStatus, "ready");
    assert.ok((await lines(m.meetingId)).length > 0);
    assert.equal(audio(m.recordingId!), false, "what was made during the call goes with the audio");
  } finally {
    delete process.env.PBS_AHEAD_MS;
  }
});

test("a call the notetaker is in: its sound so far is transcribed, and still fits the sound PBS stores after the call", { skip, timeout: 120_000 }, async () => {
  process.env.PBS_AHEAD_MS = "10000";
  const file = path.join(tmp, "call.ogg");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "aevalsrc=0.4*sin(2000*t)*mod(floor(t)*7\\,10)/10:d=26:s=48000", "-ac", "1", "-c:a", "libopus", file]);
  const whole = readFileSync(file);
  let sound = whole.subarray(0, Math.floor(whole.length * 0.75));
  const { setBotAdapter } = await import("./notetaker-bot");
  const unused = async () => assert.fail("not in this test");
  setBotAdapter({ join: unused, poll: unused, leave: unused, audio: async (_id: number, unfinished?: boolean) => (unfinished ? new Response(new Uint8Array(sound)).body : null) } as never);
  try {
    const m = await x.svc.startMeeting(owner, { title: "ZZ pipeline bot ahead", mode: "online", platform: "other", customUrl: "https://meet.example.com/zz-ahead", language: "en", attendees: [], consent: true });
    await x.db.update(x.schema.recordings).set({ startedAt: new Date(Date.now() - 26_000), channels: [] }).where(eq(x.schema.recordings.id, m.recordingId!));
    await x.db.execute(sql`update meetings set options = options || '{"nt":{"state":"in_call","since":"2026-12-24T05:00:00Z","attempts":1,"capture":true,"audio":[{"id":7,"offsetMs":0}]}}'::jsonb where id = ${m.meetingId}`);
    await x.jobs.queueAhead(ws.id);
    await x.worker.drain();
    assert.ok(JSON.parse(readFileSync(path.join(tmp, "ws", ws.id, m.recordingId!, "ahead-tab.json"), "utf8")).pieces.length >= 1);
    // The call is over: what collect() does.
    sound = whole;
    const chat = [{ name: "ZZ Asha", text: "task: send the price list, https://example.com/a", at: Date.now() - 20_000 }, { name: "ZZ Asha", text: "by Friday", at: Date.now() - 20_000 }];
    await x.jobs.storeBotAudio(m.meetingId, 0, new Response(new Uint8Array(whole)).body!, [], chat);
    await x.db.execute(sql`update meetings set options = options - 'nt' where id = ${m.meetingId}`);
    const before = asked.engine.length;
    await x.svc.stopMeeting(owner, m.meetingId);
    await drainAll();
    const after = asked.engine.slice(before).reduce((n, b) => n + b.length, 0) / 32_000;
    assert.ok(after > 0 && after < 22, `only the end is sent after the call: ${after} s`);
    assert.equal((await meeting(m.meetingId)).status, "ready");
    const all = await lines(m.meetingId);
    const typed = all.filter((l) => l.text.startsWith("In the chat: "));
    assert.ok(all.length > typed.length);
    assert.deepEqual(typed.map((l) => l.text).sort(), ["In the chat: by Friday", "In the chat: task: send the price list, https://example.com/a"], "what was typed is in the transcript, word for word");
    assert.equal(audio(m.recordingId!), false);
  } finally {
    setBotAdapter(null);
    delete process.env.PBS_AHEAD_MS;
  }
});

test("a long transcript is tidied in several requests at once, every line once", { skip, timeout: 120_000 }, async () => {
  const m = await run("ZZ pipeline long clean-up");
  await x.svc.appendTranscriptSegments(m.id, m.rec, "mic", Array.from({ length: 200 }, (_, i) => ({ startMs: 100_000 + i * 1000, endMs: 100_900 + i * 1000, text: "um so we will send the file to kasif on Friday", speaker: "speaker_1" })), "repair", { mode: "in_person" });
  const before = asked.cleanup;
  atOnce.most = 0;
  const done = await (await import("./cleanup")).cleanTranscript(m.id);
  assert.equal(asked.cleanup - before, 4);
  assert.ok(atOnce.most > 1, `${atOnce.most} at once`);
  assert.equal(done!.inputTokens, 40);
  assert.equal((await lines(m.id)).filter((l) => l.text === "So we will send the file to Kasif on Friday.").length, 201);
});

test("an owner and dates the answer invents are not saved", { skip, timeout: 120_000 }, async () => {
  invent = true;
  const m = await run("ZZ pipeline invented").finally(() => (invent = false));
  assert.equal((await meeting(m.id)).summaryStatus, "ready");
  const items = await x.db.select().from(x.schema.meetingActionItems).where(eq(x.schema.meetingActionItems.meetingId, m.id)).orderBy(sql`${x.schema.meetingActionItems.position} collate "C"`);
  assert.deepEqual(items.map((i) => i.text), ["Send the file", "Refuse the payment"]);
  const [send, refuse] = items;
  // Nobody called Zubeida spoke, attends or is named: no owner. "Friday" was said, so the words stay and the day is counted again.
  assert.equal(send.ownerName, null);
  assert.equal(send.ownerUserId, null);
  assert.equal(send.dueText, "Friday");
  const { meetingDay, resolveDue } = await import("../../lib/meetings/verify");
  const { workspaceMeta } = await import("./core");
  const day = meetingDay((await meeting(m.id)).heldAt, (await workspaceMeta(ws.id)).timeZone);
  // On a Friday "Friday" has two readings, so nothing is worked out; the answer's date from 2020 still goes.
  assert.equal(send.dueDate, resolveDue("Friday", day)!.best);
  // Kasif is named in the transcript; the date rests on no spoken word in the cited line.
  assert.equal(refuse.ownerName, "Kasif");
  assert.equal(refuse.dueDate, null);
});

test("the engine fails: the audio is kept and Try again finishes the job", { skip, timeout: 120_000 }, async () => {
  down.engine = true;
  const m = await run("ZZ pipeline engine");
  assert.equal((await meeting(m.id)).status, "failed");
  assert.equal(audio(m.rec), true);
  down.engine = false;
  await x.svc.completeRecordingUpload(m.who, m.rec);
  await drainAll();
  assert.equal((await meeting(m.id)).status, "ready");
  assert.equal((await lines(m.id)).length, 2);
  assert.equal(audio(m.rec), false);
});

test("voice separation fails: the transcript and notes are still made", { skip, timeout: 120_000 }, async () => {
  writeFileSync(path.join(tmp, "voices-down"), "");
  const m = await run("ZZ pipeline voices");
  rmSync(path.join(tmp, "voices-down"));
  assert.equal((await meeting(m.id)).status, "ready");
  assert.equal((await meeting(m.id)).summaryStatus, "ready");
  assert.equal((await lines(m.id)).length, 2);
});

test("the clean-up fails: the notes are written from the text as it is", { skip, timeout: 120_000 }, async () => {
  down.cleanup = true;
  const m = await run("ZZ pipeline cleanup");
  down.cleanup = false;
  assert.equal((await meeting(m.id)).summaryStatus, "ready");
  assert.deepEqual((await lines(m.id)).map((s) => s.originalText), [null, null]);
  assert.ok(asked.notes.some((n) => n.includes("um so we will send")));
});

test("the notes fail: the cleaned transcript stays and they can be asked for again", { skip, timeout: 120_000 }, async () => {
  down.notes = true;
  const m = await run("ZZ pipeline notes");
  assert.equal((await meeting(m.id)).status, "ready");
  assert.equal((await meeting(m.id)).summaryStatus, "failed");
  assert.match((await lines(m.id))[0].text, /^So we will/);
  down.notes = false;
  const before = asked.cleanup;
  const { requestSummary } = await import("./summary");
  assert.equal((await requestSummary(m.who, m.id, "regenerate")).status, "queued");
  await drainAll();
  assert.equal((await meeting(m.id)).summaryStatus, "ready");
  assert.equal(asked.cleanup, before, "lines are not cleaned twice");
});

test("a long transcription holds up no other meeting job, and only one is transcribed at a time", { skip, timeout: 120_000 }, async () => {
  const until = async (what: string, ok: () => Promise<boolean> | boolean, ms = 30_000) => {
    for (const end = Date.now() + ms; !(await ok()); ) {
      assert.ok(Date.now() < end, what);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const jobsOf = async (rec: string, kind: string) => [...(await x.db.execute<{ status: string }>(sql`select status from meeting_jobs where kind = ${kind} and payload->>'recordingId' = ${rec}`))].map((r) => r.status);
  const record = async (title: string) => {
    const [who] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `${title.replace(/\W/g, "")}-${ws.id.slice(0, 6)}@example.com`, name: title, role: "member" }).returning();
    const m = await x.svc.startMeeting(who, { title, mode: "in_person", language: "en", attendees: [], consent: true });
    await all(m.recordingId!, "mic", who);
    await x.svc.stopMeeting(who, m.meetingId);
    return { id: m.meetingId, rec: m.recordingId! };
  };
  let release = () => {};
  hold = new Promise<void>((r) => (release = r));
  let notetaker = 0;
  const { startMeetingsWorker } = await import("../../../server/meetings-worker");
  const timer = startMeetingsWorker(200, async () => void notetaker++);
  try {
    const before = asked.engine.length;
    const long = await record("ZZ pipeline long");
    await until("the long one is being transcribed", () => asked.engine.length === before + 1);
    const next = await record("ZZ pipeline next");
    await until("the next one is finalized meanwhile", async () => (await jobsOf(next.rec, "finalize"))[0] === "done");
    await until("and its notes job runs", async () => [...(await x.db.execute(sql`select 1 from meeting_jobs where kind = 'summarize' and locked_at is not null and payload->>'summaryId' in (select id::text from meeting_summaries where meeting_id = ${next.id})`))].length > 0);
    const seen = notetaker;
    await until("the notetaker scheduler keeps running", () => notetaker > seen, 20_000);
    assert.deepEqual(await jobsOf(next.rec, "repair_gaps"), ["queued"], "waits for the engine");
    assert.equal(asked.engine.length, before + 1);
    release();
    await until("both get transcribed", async () => (await jobsOf(long.rec, "repair_gaps"))[0] === "done" && (await jobsOf(next.rec, "repair_gaps"))[0] === "done", 60_000);
  } finally {
    release();
    clearInterval(timer);
  }
});

// N4: what "Download the audio" saves from real recorder output goes through "Upload recording".
for (const type of ["webm", "mp4"]) {
  test(`the downloaded ${type} of refused pieces uploads and is transcribed`, { skip, timeout: 120_000 }, async () => {
    const { pieceFiles } = await import("../../lib/meetings/capture-rules");
    const blob = (name: string) => new Blob([new Uint8Array(readFileSync(path.join(import.meta.dirname, "../../lib/meetings/fixtures", name)))], { type: `audio/${type}` });
    const base = { recordingId: "abcdefgh-1", channel: "mic", durationMs: 10_000, session: 0 };
    const [file] = pieceFiles([{ ...base, seq: 0, startMs: 0, sent: true, blob: blob(`recorder-first.${type}`) }, { ...base, seq: 6, startMs: 60_000, blob: blob(`recorder-late.${type}`) }]);
    const data = new Uint8Array(await file.blob.arrayBuffer());
    const [who] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `up-${type}-${ws.id.slice(0, 6)}@example.com`, name: "ZZ up", role: "member" }).returning();
    const m = await x.svc.startRecordingUpload(who, { title: `ZZ upload ${type}`, language: "en", consent: true, sourceName: file.name, sizeBytes: data.length, heldAt: new Date() });
    await x.svc.uploadRecordingChunk(who, m.recordingId!, { channel: "upload", seq: 0, startMs: 0, durationMs: 0, mime: `audio/${type}`, sha256: sha(data), bytes: data });
    await x.svc.completeRecordingUpload(who, m.recordingId!);
    // The test before this one can still have a transcription running: one at a time, so this one waits its turn.
    for (const end = Date.now() + 60_000; Date.now() < end && (await meeting(m.meetingId)).status !== "ready"; await new Promise((r) => setTimeout(r, 200))) await drainAll();
    assert.equal((await meeting(m.meetingId)).status, "ready");
    assert.ok((await lines(m.meetingId)).length > 0);
  });
}

test("a recording abandoned more than a day ago is transcribed, but its notes wait for the button", { skip, timeout: 120_000 }, async () => {
  const [who] = await x.db.insert(x.schema.users).values({ workspaceId: ws.id, email: `old-${ws.id.slice(0, 6)}@example.com`, name: "ZZ Old", role: "member" }).returning();
  const m = await x.svc.startMeeting(who, { title: "ZZ abandoned", mode: "in_person", language: "en", attendees: [], consent: true });
  await all(m.recordingId!, "mic", who);
  await x.db.update(x.schema.meetings).set({ lastHeartbeatAt: new Date(Date.now() - 3 * 86_400_000) }).where(eq(x.schema.meetings.id, m.meetingId));
  await x.jobs.staleMeetingCheck(new Date(), ws.id);
  await drainAll();
  assert.equal((await meeting(m.meetingId)).status, "ready");
  assert.ok((await lines(m.meetingId)).length > 0);
  assert.equal((await notes(m.meetingId)).length, 0, "no notes were written without asking");
  assert.equal((await meeting(m.meetingId)).summaryStatus, "none");
  const { requestSummary } = await import("./summary");
  await requestSummary(who, m.meetingId, "regenerate");
  await drainAll();
  assert.equal((await notes(m.meetingId)).length, 1);
});
